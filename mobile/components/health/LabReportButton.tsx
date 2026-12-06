// "Read a report" on the phone's Health screen, the twin of the web
// LabReportModal (pages/health.tsx): a photo, a picture from the library or
// a PDF is uploaded, then the readLabReport mutation reads every value with
// Claude, saves the results (lib/lab-results.ts) and keeps the file with them.

import { useState } from "react";
import { ActivityIndicator, ActionSheetIOS, Alert, Platform, Pressable, Text } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";

import { getClient } from "../../lib/amplify";
import { uploadAttachmentFile } from "../../lib/attachments-upload";
import { ACCENT } from "../finance/ui";

const READABLE = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

type Picked = { uri: string; mimeType: string; fileName: string };

async function pick(source: "camera" | "library" | "file"): Promise<Picked | null> {
  if (source === "file") {
    const res = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/*"], copyToCacheDirectory: true });
    if (res.canceled || !res.assets[0]) return null;
    const a = res.assets[0];
    return { uri: a.uri, mimeType: a.mimeType ?? (a.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg"), fileName: a.name };
  }
  const perm = source === "camera" ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    Alert.alert(source === "camera" ? "Camera permission needed" : "Photo library permission needed");
    return null;
  }
  const opts = { mediaTypes: ["images"] as ImagePicker.MediaType[], quality: 0.9 };
  const res = source === "camera" ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
  if (res.canceled || !res.assets[0]) return null;
  const a = res.assets[0];
  return { uri: a.uri, mimeType: a.mimeType ?? "image/jpeg", fileName: a.fileName ?? "lab-report.jpg" };
}

export function LabReportButton({ personId, onSaved }: { personId: string; onSaved: () => void }) {
  const [stage, setStage] = useState<"idle" | "uploading" | "reading">("idle");

  async function run(source: "camera" | "library" | "file") {
    const picked = await pick(source);
    if (!picked) return;
    const contentType = picked.mimeType === "image/jpg" ? "image/jpeg" : picked.mimeType;
    if (!READABLE.includes(contentType)) {
      Alert.alert("Can't read that file", "Use a PDF or a JPEG / PNG photo of the report.");
      return;
    }
    try {
      setStage("uploading");
      const up = await uploadAttachmentFile({ uri: picked.uri, contentType, filename: picked.fileName, parentType: "PERSON", parentId: personId });
      setStage("reading");
      const res = await getClient().mutations.readLabReport({ personId, s3Key: up.s3Key, filename: up.filename, contentType: up.contentType });
      if (res.errors?.length) throw new Error(res.errors[0].message);
      let data: any = res.data; // eslint-disable-line @typescript-eslint/no-explicit-any
      while (typeof data === "string") data = JSON.parse(data);
      if (!data || data.error) throw new Error(data?.error ?? "No answer");
      const lines: string[] = data.lines ?? [];
      Alert.alert(
        `Saved ${lines.length} result${lines.length === 1 ? "" : "s"}${data.panel ? ` (${data.panel})` : ""}`,
        `${lines.join("\n")}\n\nThe report is in the panel's files. Check the values against it.`,
      );
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      Alert.alert(
        "Couldn't read the report",
        /timed? ?out|timeout/i.test(msg) ? "It's taking longer than usual. The results may still appear in a minute; pull to refresh before trying again." : msg,
      );
    } finally {
      setStage("idle");
    }
  }

  function choose() {
    const options = ["Take a photo", "Choose a photo", "Choose a PDF or file", "Cancel"];
    const sources = ["camera", "library", "file"] as const;
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions({ options, cancelButtonIndex: 3, title: "Read a lab report" }, (i) => {
        if (i < 3) void run(sources[i]);
      });
    } else {
      Alert.alert("Read a lab report", undefined, [
        ...sources.map((s, i) => ({ text: options[i], onPress: () => void run(s) })),
        { text: "Cancel", style: "cancel" as const },
      ]);
    }
  }

  return (
    <Pressable onPress={choose} disabled={stage !== "idle"} hitSlop={8} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {stage !== "idle" && <ActivityIndicator size="small" />}
      <Text style={{ color: ACCENT, fontWeight: "600" }}>{stage === "uploading" ? "Uploading…" : stage === "reading" ? "Reading…" : "Read a report"}</Text>
    </Pressable>
  );
}
