// Shows a file saved on the phone (a trip saved for offline use) full
// screen: PDFs and other documents in a WebView with read access to the
// trip's folder only, images as an image. The share button hands the file
// to the iOS share sheet (Files, AirDrop, Wallet for a .pkpass). Builds
// without react-native-webview go straight to the share sheet.

import { useMemo } from "react";
import { Image, Modal, NativeModules, Pressable, StyleSheet, Text, TurboModuleRegistry, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import * as Sharing from "expo-sharing";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadWebView(): any | null {
  try {
    const native = TurboModuleRegistry.get("RNCWebViewModule") ?? NativeModules.RNCWebViewModule ?? NativeModules.RNCWebView;
    if (!native) return null;
    return require("react-native-webview").WebView;
  } catch {
    return null;
  }
}

export interface ViewedFile {
  uri: string;
  /** The trip's folder, the only place the WebView may read. */
  dirUri: string;
  title: string;
  contentType: string | null;
}

export async function shareLocalFile(uri: string): Promise<void> {
  if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri);
}

export function canViewInApp(): boolean {
  return !!loadWebView();
}

export function OfflineFileViewer({ file, onClose }: { file: ViewedFile | null; onClose: () => void }) {
  const WebView = useMemo(loadWebView, []);
  const isImage = !!file?.contentType?.startsWith("image/");
  return (
    <Modal visible={!!file} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView style={styles.screen} edges={["top", "bottom"]}>
        <View style={styles.header}>
          <Pressable onPress={onClose} hitSlop={12} style={styles.btn}>
            <Ionicons name="close" size={26} color="#735f55" />
          </Pressable>
          <Text style={styles.title} numberOfLines={1}>
            {file?.title}
          </Text>
          <Pressable onPress={() => file && void shareLocalFile(file.uri)} hitSlop={12} style={styles.btn}>
            <Ionicons name="share-outline" size={22} color="#735f55" />
          </Pressable>
        </View>
        {file &&
          (isImage ? (
            <Image source={{ uri: file.uri }} style={styles.body} resizeMode="contain" />
          ) : WebView ? (
            <WebView
              source={{ uri: file.uri }}
              originWhitelist={["file://*"]}
              allowingReadAccessToURL={file.dirUri}
              allowFileAccess
              javaScriptEnabled={false}
              style={styles.body}
            />
          ) : (
            <View style={styles.center}>
              <Text style={styles.note}>This version of the app can't show it here.</Text>
              <Pressable onPress={() => void shareLocalFile(file.uri)} style={styles.shareBtn}>
                <Text style={styles.shareText}>Open with…</Text>
              </Pressable>
            </View>
          ))}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#fff" },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 8, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e5e5e5" },
  btn: { padding: 4 },
  title: { flex: 1, fontSize: 16, fontWeight: "600", color: "#222", textAlign: "center" },
  body: { flex: 1, backgroundColor: "#f7f7f7" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  note: { color: "#666", textAlign: "center" },
  shareBtn: { backgroundColor: "#735f55", paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10 },
  shareText: { color: "#fff", fontWeight: "600" },
});
