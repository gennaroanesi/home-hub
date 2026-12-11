# Operations layer (`lib/ops/`)

Status: 2026-12-11. Almost every domain is on it: tasks, trips (`list_trips`, `create_trip` / `update_trip`
used by the web and phone forms too), calendar days, shopping, checklists, the document vault's metadata
reads and more. What's left as legacy tools in `amplify/functions/agent/handler.ts` is Janet-only by nature
(Duo pushes and their follow-ups, files sent in the WhatsApp message: `request_document_download`,
`check_document_auth`, `control_device`, `check_device_auth`, `send_photos`, `attach_file`) plus calendar
events, home devices, weather, attachments, the health tools and `suggest_outfit`; they read every page
(`listAllPages`) and use the household's time zone, like the ops.

## Why

The same action used to be written several times: the web page wrote to
DynamoDB itself (validation and defaults in React), Janet had her own copy
as a tool, the Muse API borrowed Janet's copy, and custom AppSync mutations
were wired one by one. An operation is now written once and every surface
is generated from it.

## Shape

```
lib/ops/
  define.ts      defineOp({ name, domain, description, access, input, output, run })
  context.ts     OpContext: data client, image storage, who is acting (person + via)
  registry.ts    OPS, findOp, runOp (validate → access check → run), toolDefinition, opJsonSchemas
  people.ts      resolvePerson (personId | personName | the actor)
  storage.ts     S3 image storage used by the Lambdas
  <domain>.ts    one file per domain (wardrobe.ts, later inventory.ts, tasks.ts …);
                 a domain that grows too big becomes a folder with an index.ts
lib/ops-client.ts  typed callOp(client, name, input) for web + mobile

amplify/functions/ops/     runs any op; exposed as the runOp(name, input) AppSync mutation
amplify/functions/agent/   Janet: tools = legacy tools + registry; runs ops in-process
pages/api/v1/              external API: OpenAPI from the tool list (ops carry typed output + x-access)
scripts/hh.ts              generic CLI over the external API (dry run unless --yes for writes)
.claude/skills/home-hub-cli/  how to use hh
```

| Surface | Reaches an op through |
|---|---|
| Web / mobile | `callOp(client, "save_wardrobe_item", …)` → `runOp` mutation (Cognito, `home-users`) |
| Janet (WhatsApp) | her tool list, built from the registry; executed in her Lambda |
| External API (Muse, other clients) | `POST /api/v1/tools/<name>`, spec generated from the registry; `/api/muse/*` still works as a rewrite |
| CLI | `hh <name> --field value`, generated from the spec |

## Rules

- **One zod schema per op input and output.** Input validates every caller
  and becomes Claude's tool schema and the OpenAPI request body
  (`z.toJSONSchema`). Output types the client and the OpenAPI response.
- **Op names are snake_case verbs** (`save_wardrobe_item`) so they double as
  tool names and API paths.
- **Access:** `read`, `write` or `sensitive`. Sensitive ops are never exposed
  on the API or CLI; the CLI dry-runs anything that isn't `read` unless `--yes`.
- **Plain reads stay on GraphQL.** Pages keep listing models directly (fast,
  live). Ops are for writes with rules and for computed reads (suggestions,
  trip plans).
- **Long ops** (Claude calls) keep the async pattern: write a GENERATING row,
  return its id, let the client poll. AppSync times out at 30s.
- **Person:** ops take `personId` or `personName`; if neither, the actor
  (Janet's sender, the API client's `sender`). The web always passes `personId`.

## API clients (keys for third-party services)

Each external caller has its own bearer key, so one can be revoked without
breaking the others. The list is the Secrets Manager secret
`home-hub/api-clients` (`{"clients": [{name, keyHash, sender, disabledAt}]}`,
lib/api-clients.ts): only the key's SHA-256 is stored, and `sender` is the
household member the client acts as. `withApiKey` re-reads it every 5 minutes,
so adding or revoking a key needs no redeploy. The Hosting compute role's read
grant is in amplify/backend.ts (needs `HOME_HUB_COMPUTE_ROLE_NAME` at deploy).

```bash
AWS_PROFILE=amplify-dev npm run api-clients -- add <name> --sender <member> [--note "…"]   # prints the key once
AWS_PROFILE=amplify-dev npm run api-clients -- list | rotate <name> | revoke <name> | restore <name> | remove <name>
```

Give the service the key, `Authorization: Bearer <key>`, and the spec at
`/api/v1/openapi.json`. The old single `MUSE_API_KEY` / `MUSE_SENDER` from the
Hosting env still works (logged as client `muse-env`); to move it into the
secret unchanged: `MUSE_API_KEY=… npm run api-clients -- add muse --sender <member> --key-from-env MUSE_API_KEY`,
then drop the env vars. Each call logs `[external-api] <client> <method> <path>`.

## Firewall on the external API

The Amplify-created WAF sits in front of `/api/v1/*` (the web, mobile and
Janet paths go through AppSync and don't pass it). A block shows up as a
CloudFront 403 before the app sees the request, so a bad key returning 401
means the request got through.

- **Size:** `SizeRestrictions_BODY` blocked bodies from 8,192 bytes, which
  stopped whole-note saves. It's been on Count since 2026-11-01, for the whole
  site. This lives in AWS, not in the repo: if the ACL is ever recreated, run
  `AWS_PROFILE=admin node scripts/waf-allow-large-bodies.mjs --apply`.
- **Content:** other rules are still on, so text containing `../` gets a 403,
  even in a small note.

## Tests

- **Unit** (`npm test`): each domain's ops against a fake data client
  (`lib/ops/<domain>.test.ts`), image storage against a fake S3
  (`storage.test.ts`), `callOp`, the OpenAPI generator (`lib/external-api.test.ts`)
  and the CLI's flag parsing (`scripts/hh.test.ts`).
- **Integration, after each deploy** (`npm run ops-smoke -- <outputs.json>`):
  hits the deployed runOp mutation, the agent Lambda's API entry points and
  the external API with reads and deliberately invalid writes only. See the
  script header for setup.

## Migrating a domain

1. Write `lib/ops/<domain>.ts` with the ops and their tests; add them to `OPS`.
2. Delete the matching legacy tool definitions and `case`s from the agent
   handler (registry names win, so Janet and Muse keep the same names).
3. Point the web/mobile writes at `callOp`.
4. Fold the domain's custom mutations into ops when they're next touched
   (wardrobe: `suggestOutfit`, `planTripOutfits` are still separate).
