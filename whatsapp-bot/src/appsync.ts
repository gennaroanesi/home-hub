import { SignatureV4 } from "@smithy/signature-v4";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { HttpRequest } from "@smithy/protocol-http";
import { Sha256 } from "@aws-crypto/sha256-js";

const APPSYNC_ENDPOINT = process.env.APPSYNC_ENDPOINT!;
const REGION = process.env.AWS_REGION || "us-east-1";

const signer = new SignatureV4({
  credentials: defaultProvider(),
  region: REGION,
  service: "appsync",
  sha256: Sha256,
});

// ── Generic signed GraphQL caller ────────────────────────────────────────────

async function callAppSync<T = any>(query: string, variables: Record<string, any>): Promise<T> {
  const url = new URL(APPSYNC_ENDPOINT);
  const body = JSON.stringify({ query, variables });

  const request = new HttpRequest({
    method: "POST",
    hostname: url.hostname,
    path: url.pathname,
    headers: {
      "Content-Type": "application/json",
      host: url.hostname,
    },
    body,
  });

  const signed = await signer.sign(request);

  const res = await fetch(APPSYNC_ENDPOINT, {
    method: "POST",
    headers: signed.headers as Record<string, string>,
    body,
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`AppSync request failed: ${res.status} ${text}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`AppSync errors: ${JSON.stringify(json.errors)}`);
  }
  return json.data as T;
}

// ── Agent invocation ─────────────────────────────────────────────────────────

const INVOKE_MUTATION = `
  mutation InvokeHomeAgent(
    $message: String!
    $history: AWSJSON
    $sender: String
    $imageS3Keys: [String]
    $chatContext: AWSJSON
  ) {
    invokeHomeAgent(
      message: $message
      history: $history
      sender: $sender
      imageS3Keys: $imageS3Keys
      chatContext: $chatContext
    ) {
      message
      actionsTaken {
        tool
        result
      }
      attachments {
        type
        url
        caption
      }
    }
  }
`;

export interface AgentAttachment {
  type: string; // "image"
  url: string;
  caption?: string | null;
}

interface AgentResponse {
  message: string;
  actionsTaken?: { tool: string; result: any }[];
  attachments?: AgentAttachment[];
}

export interface HistoryAttachment {
  // PDFs need different Claude content-block handling, but the handler
  // only rehydrates images from history currently (for multi-turn image
  // memory). PDFs in history stay as text-only context — user messages
  // that included a PDF remain in the transcript, but the file bytes
  // aren't replayed. Extend the handler rehydration loop if that
  // changes.
  type: "image" | "pdf";
  s3Key: string;
}

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
  // Only populated on user turns — image attachments forwarded in the
  // current or prior turns so the agent handler can rehydrate bytes from
  // S3 and replay them as image content blocks.
  attachments?: HistoryAttachment[];
}

export interface ChatContext {
  channel: "WA_GROUP" | "WA_DM" | "WEB";
  chatJid: string | null;
}

export async function invokeHomeAgent(
  message: string,
  sender: string,
  history: HistoryMessage[] = [],
  imageS3Keys?: string[],
  chatContext?: ChatContext
): Promise<AgentResponse> {
  const data = await callAppSync<{ invokeHomeAgent: AgentResponse }>(INVOKE_MUTATION, {
    message,
    sender,
    // The agent's `history` arg is AWSJSON — must be a serialized string,
    // not an object. AppSync rejects raw objects with a 400 otherwise.
    history: history.length ? JSON.stringify(history) : null,
    // Omit the field entirely (null) when no images — keeps the mutation
    // equivalent to the pre-phase-3 shape for text-only calls.
    imageS3Keys: imageS3Keys && imageS3Keys.length > 0 ? imageS3Keys : null,
    // chatContext is AWSJSON — serialize it.
    chatContext: chatContext ? JSON.stringify(chatContext) : null,
  });
  return data.invokeHomeAgent;
}

// ── Outbound message queue ───────────────────────────────────────────────────

export interface OutboundMessage {
  id: string;
  channel: "WHATSAPP";
  target: "GROUP" | "PERSON";
  personId: string | null;
  groupJid: string | null;
  text: string;
  status: "PENDING" | "SENT" | "FAILED";
  kind: string | null;
  createdAt: string;
}

// Index-backed query against the homeOutboundMessage GSI on `status`.
// The previous incarnation used `listHomeOutboundMessages(filter: { status: { eq: PENDING } }, limit: 50)`,
// which does a Scan + post-filter. Once the table grew past ~50 SENT
// rows the PENDING needle could land outside the scan window and the
// poller silently returned empty (root cause of "Janet didn't send").
// We use the auto-generated GSI query directly and paginate to be
// robust to backlogs. Filter argument is omitted so we don't trip the
// lowercase-model casing bug (auto-memory: feedback_amplify_listbyfield_lowercase_bug).
const LIST_PENDING_QUERY = `
  query ListPending($nextToken: String) {
    listHomeOutboundMessageByStatus(status: PENDING, limit: 100, nextToken: $nextToken) {
      items {
        id
        channel
        target
        personId
        groupJid
        text
        status
        kind
        createdAt
      }
      nextToken
    }
  }
`;

export async function listPendingOutboundMessages(): Promise<OutboundMessage[]> {
  const all: OutboundMessage[] = [];
  let nextToken: string | null = null;
  // Hard cap on pages just so a runaway backlog or a stuck nextToken
  // can't pin the poller. 10 × 100 = 1000 PENDING rows is way more
  // than we'd ever realistically queue in a 5s window.
  for (let page = 0; page < 10; page++) {
    const data: {
      listHomeOutboundMessageByStatus: {
        items: OutboundMessage[];
        nextToken: string | null;
      };
    } = await callAppSync(LIST_PENDING_QUERY, { nextToken });
    const conn = data.listHomeOutboundMessageByStatus;
    if (conn?.items?.length) all.push(...conn.items);
    if (!conn?.nextToken) break;
    nextToken = conn.nextToken;
  }
  return all;
}

const UPDATE_OUTBOUND_MUTATION = `
  mutation UpdateOutbound($input: UpdateHomeOutboundMessageInput!) {
    updateHomeOutboundMessage(input: $input) {
      id
      status
    }
  }
`;

export async function markOutboundMessageSent(id: string): Promise<void> {
  await callAppSync(UPDATE_OUTBOUND_MUTATION, {
    input: {
      id,
      status: "SENT",
      sentAt: new Date().toISOString(),
    },
  });
}

export async function markOutboundMessageFailed(id: string, error: string): Promise<void> {
  await callAppSync(UPDATE_OUTBOUND_MUTATION, {
    input: {
      id,
      status: "FAILED",
      error: error.slice(0, 500),
    },
  });
}

// ── Person lookup (for resolving DM targets) ─────────────────────────────────

export interface PersonLite {
  id: string;
  name: string;
  phoneNumber: string | null;
}

const GET_PERSON_QUERY = `
  query GetPerson($id: ID!) {
    getHomePerson(id: $id) {
      id
      name
      phoneNumber
    }
  }
`;

export async function getPerson(id: string): Promise<PersonLite | null> {
  const data = await callAppSync<{ getHomePerson: PersonLite | null }>(GET_PERSON_QUERY, { id });
  return data.getHomePerson;
}

// ── List household members (for DM phone-number cache) ──────────────────────
// Only household members (home-users, active) may DM the bot. homePerson
// also holds contacts (friends, family) whose phone numbers must not get
// them a Janet session. Same rule as lib/household.ts.

const LIST_PERSONS_QUERY = `
  query ListPersons($nextToken: String) {
    listHomePeople(limit: 1000, nextToken: $nextToken) {
      items {
        id
        name
        phoneNumber
        groups
        active
      }
      nextToken
    }
  }
`;

export async function listPersons(): Promise<PersonLite[]> {
  type Row = PersonLite & { groups: (string | null)[] | null; active: boolean | null };
  const out: PersonLite[] = [];
  let nextToken: string | null = null;
  do {
    const data: { listHomePeople: { items: Row[]; nextToken: string | null } } = await callAppSync(LIST_PERSONS_QUERY, { nextToken });
    for (const p of data.listHomePeople.items ?? []) {
      if (p.active === false || !(p.groups ?? []).includes("home-users")) continue;
      out.push({ id: p.id, name: p.name, phoneNumber: p.phoneNumber });
    }
    nextToken = data.listHomePeople.nextToken;
  } while (nextToken);
  return out;
}

// ── Inbound message + attachment APIs (async pipeline) ──────────────────────
// The bot persists every received message to homeInboundMessage before
// invoking the agent Lambda directly. Attachments are stored in
// homeAttachment rows (parentType=INBOUND_MESSAGE). The Lambda picks both
// up by inboundMessageId, processes, and writes responses back to
// homeOutboundMessage + homeAttachment (parentType=OUTBOUND_MESSAGE).

const CREATE_INBOUND_MUTATION = `
  mutation CreateInbound($input: CreateHomeInboundMessageInput!) {
    createHomeInboundMessage(input: $input) {
      id
    }
  }
`;

export interface InboundMessageInput {
  waMessageId: string;
  chatJid: string;
  senderJid: string;
  senderJidAlt?: string | null;
  senderName?: string | null;
  senderPersonId?: string | null;
  channel: "WA_GROUP" | "WA_DM";
  text?: string | null;
}

// Rows are the message log (Settings → WhatsApp → Message log); DynamoDB
// clears them after 90 days.
const INBOUND_TTL_SECONDS = 90 * 24 * 3600;
const inboundExpiry = () => Math.floor(Date.now() / 1000) + INBOUND_TTL_SECONDS;

export async function createInboundMessage(input: InboundMessageInput): Promise<string> {
  const data = await callAppSync<{ createHomeInboundMessage: { id: string } }>(
    CREATE_INBOUND_MUTATION,
    { input: { ...input, status: "PENDING", expiresAt: inboundExpiry() } }
  );
  return data.createHomeInboundMessage.id;
}

/** A message the bot got but didn't hand to Janet, kept for the message log with why. */
export async function createIgnoredMessage(input: InboundMessageInput, reason: string): Promise<void> {
  await callAppSync(CREATE_INBOUND_MUTATION, {
    input: { ...input, status: "IGNORED", ignoredReason: reason, expiresAt: inboundExpiry() },
  });
}

const UPDATE_INBOUND_MUTATION = `
  mutation UpdateInbound($input: UpdateHomeInboundMessageInput!) {
    updateHomeInboundMessage(input: $input) {
      id
    }
  }
`;

/** The bot couldn't hand the message to Janet (the invoke failed). */
export async function markInboundFailed(id: string, error: string): Promise<void> {
  await callAppSync(UPDATE_INBOUND_MUTATION, { input: { id, status: "FAILED", error: error.slice(0, 500) } });
}

const CREATE_ATTACHMENT_MUTATION = `
  mutation CreateAttachment($input: CreateHomeAttachmentInput!) {
    createHomeAttachment(input: $input) {
      id
    }
  }
`;

export interface AttachmentInput {
  parentType: "INBOUND_MESSAGE" | "OUTBOUND_MESSAGE";
  parentId: string;
  s3Key: string;
  filename: string;
  contentType: string;
  sizeBytes?: number | null;
  caption?: string | null;
  uploadedBy?: string | null;
}

export async function createAttachment(input: AttachmentInput): Promise<string> {
  const data = await callAppSync<{ createHomeAttachment: { id: string } }>(
    CREATE_ATTACHMENT_MUTATION,
    { input }
  );
  return data.createHomeAttachment.id;
}

// Used by the outbound poller: fetch attachments linked to the outbound
// message so we can deliver them as Baileys media messages after the
// main text send.
const LIST_ATTACHMENTS_BY_PARENT_QUERY = `
  query ListAttachmentsByParent($parentId: ID!) {
    listHomeAttachments(filter: { parentId: { eq: $parentId } }, limit: 50) {
      items {
        id
        s3Key
        filename
        contentType
        caption
      }
    }
  }
`;

export interface AttachmentRow {
  id: string;
  s3Key: string;
  filename: string | null;
  contentType: string | null;
  caption: string | null;
}

export async function listAttachmentsByParent(parentId: string): Promise<AttachmentRow[]> {
  const data = await callAppSync<{ listHomeAttachments: { items: AttachmentRow[] } }>(
    LIST_ATTACHMENTS_BY_PARENT_QUERY,
    { parentId }
  );
  return data.listHomeAttachments.items ?? [];
}

// ── Bot status (Settings → WhatsApp) and household settings ─────────────────

const BOT_STATUS_ID = "whatsapp";
const UPDATE_BOT_STATUS = `
  mutation U($input: UpdateHomeBotStatusInput!) { updateHomeBotStatus(input: $input) { id } }
`;
const CREATE_BOT_STATUS = `
  mutation C($input: CreateHomeBotStatusInput!) { createHomeBotStatus(input: $input) { id } }
`;

/** Upsert the one homeBotStatus row. */
export async function saveBotStatus(fields: Record<string, unknown>): Promise<void> {
  const input = { id: BOT_STATUS_ID, ...fields, groups: JSON.stringify(fields.groups ?? []) };
  try {
    await callAppSync(UPDATE_BOT_STATUS, { input });
  } catch (err) {
    // No row yet: the update's condition fails. Create it.
    if (!/ConditionalCheckFailed|conditional request failed/i.test(String((err as Error)?.message))) throw err;
    await callAppSync(CREATE_BOT_STATUS, { input });
  }
}

const LIST_SETTINGS = `
  query S { listHomeSettings(limit: 10) { items { id whatsappGroupJid } } }
`;

/** The household group picked on Settings → WhatsApp, if any. */
export async function getSettingsGroupJid(): Promise<string | null> {
  const data: { listHomeSettings: { items: { id: string; whatsappGroupJid: string | null }[] } } = await callAppSync(LIST_SETTINGS, {});
  return data.listHomeSettings?.items?.find((x) => x.whatsappGroupJid)?.whatsappGroupJid ?? null;
}
