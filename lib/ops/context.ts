// What an op gets to work with. Each surface builds one: the ops Lambda for
// web/mobile, the agent Lambda for Janet and the Muse API.

import type { ReminderTestRequest } from "../reminder-delivery";
import type { ExpoPushMessage } from "../expo-push";

export type OpVia = "web" | "mobile" | "whatsapp" | "api" | "cli";

/** Saves images for ops. Keys come back under `prefix` (e.g. home/wardrobe/). */
export interface OpImageStorage {
  /** Downloads an https image and stores it. */
  storeFromUrl(url: string, prefix: string): Promise<string>;
  /** Copies an image an API client uploaded via POST /uploads (home/inventory/…). */
  copyUpload(uploadKey: string, prefix: string): Promise<string>;
  /** Copies a file the app already holds (a photo sent with Janet's message, `messageImageKeys`; a camera visitor's kept photo). */
  copyStored?(key: string, prefix: string): Promise<string>;
  /** Stores image bytes already in hand (a small base64 image from the API). */
  storeBytes?(img: { data: Buffer; contentType: string }, prefix: string): Promise<string>;
  /** Stores image bytes at an exact key (a camera snapshot's thumbnail beside it). */
  putBytes?(img: { data: Buffer; contentType: string }, key: string): Promise<void>;
  /** Deletes a stored file (lib/ops/deletes.ts, only its own prefixes). */
  deleteObject?(key: string): Promise<void>;
}

/** Rekognition's face box, image-relative (0-1). */
export type FaceBox = { Width: number; Height: number; Left: number; Top: number };

/** A face search on a camera snapshot: whether it has a face, and the faces its largest one matched (best first). */
export type FaceSearch = {
  faceFound: boolean;
  matches: { faceId: string; similarity: number }[];
  /** Share of the picture (0-1) the searched face takes. */
  faceArea?: number;
};

/**
 * Cameras (lib/ops/cameras.ts, lib/camera-services.ts): snapshots from Home
 * Assistant and faces in Rekognition. The agent Lambda (Home Assistant's
 * API calls) has all of it; the ops Lambda only what forgetting needs.
 */
export interface OpCameras {
  /** The camera's current frame from Home Assistant. */
  snapshot?(camera: string): Promise<{ data: Buffer; contentType: string }>;
  /** The camera's frame at a past moment, from Unifi Protect's recording (through Home Assistant). */
  frameAt?(camera: string, atIso: string, opts?: { width?: number }): Promise<{ data: Buffer; contentType: string }>;
  /** The household's enrolled faces (the photos collection). */
  searchEnrolled?(image: Buffer): Promise<FaceSearch>;
  /** Visitors' faces (their own collection). */
  searchVisitors?(image: Buffer): Promise<FaceSearch>;
  /** Adds the image's largest face to the visitors collection; its FaceId. */
  indexVisitor?(image: Buffer): Promise<string | null>;
  deleteVisitorFaces(faceIds: string[]): Promise<void>;
  /** Adds faces of a stored picture (a key in the home-hub bucket) to the household's enrolled faces, largest first. */
  indexEnrolled?(key: string, maxFaces?: number): Promise<{ faceId: string; confidence: number; box: FaceBox }[]>;
  deleteEnrolledFaces?(faceIds: string[]): Promise<void>;
  /** Every FaceId in the enrolled (photos) collection. */
  enrolledFaceIds?(): Promise<Set<string>>;
  /** Object labels on the image (Rekognition DetectLabels): "Person", "Car"… with confidence 0-100. */
  /** People on the image (Rekognition PPE detection): confidence 0-100, the share of the picture each takes, whether their face shows. */
  detectPeople?(image: Buffer): Promise<{ confidence: number; area: number; face: boolean }[]>;
  detectLabels?(image: Buffer): Promise<{ name: string; confidence: number; area?: number }[]>;
  /** Expo push (lib/expo-push.ts). */
  push?(messages: ExpoPushMessage[]): Promise<void>;
}

/** What the agent Lambda needs to run a stored WhatsApp message (the bot's async payload). */
export interface JanetRetryRequest {
  inboundMessageId: string;
  sender: string;
  chatContext: { channel: "WA_DM" | "WA_GROUP"; chatJid: string };
  replyTarget: { target: "PERSON"; personId: string } | { target: "GROUP"; groupJid: string };
}

export interface OpContext {
  cameras?: OpCameras;
  // Amplify data client. Typed loosely for the reason given in lib/list-all.ts.
  client: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  storage: OpImageStorage;
  actor: {
    via: OpVia;
    personName?: string | null; // default person for ops that take one
    /**
     * The caller's Cognito username when the surface knows it for sure
     * (web / mobile through the ops Lambda: AppSync's verified identity).
     * Owner-only data (lib/inventory-details.ts private types) goes only to
     * its owner: this login, else the person named by personName.
     */
    username?: string | null;
    /** A WhatsApp group chat: owner-only data is never shown here. */
    groupChat?: boolean;
  };
  /**
   * A signed /api/d link to a file under home/ (lib/file-link.ts), where the
   * surface can mint one (the agent Lambda, for Janet and the API). Ops
   * leave links out when it's missing; never hand out bare S3 URLs.
   */
  fileLink?: (s3Key: string) => Promise<string>;
  /**
   * Starts the trip-looks planner (the planTripOutfits mutation's
   * arguments) in the background, where the surface can: the agent Lambda
   * invokes wardrobe-suggest asynchronously. The plan row shows progress.
   */
  startTripPlan?: (args: Record<string, unknown>) => Promise<void>;
  /**
   * Sends a reminder once now as a test (send_test_reminder), where the
   * surface can: an async invoke of the reminder sweep, which writes and
   * delivers it to the picked audience without marking the reminder fired.
   */
  testReminder?: (test: ReminderTestRequest) => Promise<void>;
  /**
   * Runs a WhatsApp message through Janet again (retry_janet_message), where
   * the surface can: an async invoke of the agent Lambda with the message's
   * id, as the bot does; the reply goes back to the same chat.
   */
  retryJanetMessage?: (req: JanetRetryRequest) => Promise<void>;
  /**
   * Looks at a just-recorded camera event in the background (record_camera_event:
   * its frames come from the recording seconds after the event), where the
   * surface can: the agent Lambda invokes itself asynchronously. Without it the
   * op does it before answering.
   */
  startCameraAnalysis?: (eventId: string) => Promise<void>;
  /** Runs rebuild_face_collection in the background (the agent Lambda invokes itself). */
  startFaceRebuild?: () => Promise<void>;
  /** S3 keys of photos sent with the message that triggered the op (Janet). */
  messageImageKeys?: string[];
}
