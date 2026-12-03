// A page note (lib/note-page.ts) on the phone: the page runs in a WebView
// with the same bridge as the web (its localStorage / hh.save() come back as
// messages and are saved on the note, debounced), links open in the browser.
// `readOnly` (the notes list's previews) runs the page without saving.
//
// react-native-webview is a native module: builds made before it was added
// don't have it, so until the next build the page opens on the web instead
// (/notes?note=<id>, in the in-app browser).

import { useEffect, useMemo, useRef } from "react";
import { Linking, NativeModules, Pressable, Text, TurboModuleRegistry, View } from "react-native";
import * as WebBrowser from "expo-web-browser";

import { getClient } from "../lib/amplify";
import { ACCENT, fs } from "./finance/ui";
import { pageDocument, parsePageState, stateFromMessage } from "../../lib/note-page";

const WEB_ORIGIN = "https://home.cristinegennaro.com";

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

export function NotePageView({ noteId, html, pageState, readOnly = false }: { noteId: string; html: string; pageState: unknown; /** A preview (the notes list): runs the page but never saves its state. */ readOnly?: boolean }) {
  const WebView = useMemo(loadWebView, []);
  // Built from the state as loaded; later saves don't reload the page.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const doc = useMemo(() => pageDocument(html, parsePageState(pageState), "phone"), [html, noteId]);
  const pending = useRef<Record<string, unknown> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const save = async () => {
    timer.current = null;
    const state = pending.current;
    pending.current = null;
    if (state) await getClient().models.homeNote.update({ id: noteId, pageState: JSON.stringify(state) as unknown as object }).catch(() => {});
  };
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        void save();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [noteId],
  );

  if (!WebView) {
    return (
      <View style={[fs.card, { gap: 10 }]}>
        <Text style={fs.text}>This note is an interactive page. This version of the app can't show it yet; it opens on the web, where it works the same (its saved state included).</Text>
        <Pressable onPress={() => void WebBrowser.openBrowserAsync(`${WEB_ORIGIN}/notes?note=${encodeURIComponent(noteId)}`)}>
          <Text style={{ color: ACCENT, fontWeight: "600" }}>Open the page</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <WebView
      originWhitelist={["*"]}
      source={{ html: doc }}
      style={{ flex: 1, backgroundColor: "#fff" }}
      javaScriptEnabled
      domStorageEnabled={false}
      setSupportMultipleWindows={false}
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onMessage={(e: any) => {
        if (readOnly) return;
        const state = stateFromMessage(e.nativeEvent.data);
        if (!state) return;
        pending.current = state;
        if (!timer.current) timer.current = setTimeout(() => void save(), 800);
      }}
      // The page itself loads; any link it follows opens outside.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onShouldStartLoadWithRequest={(req: any) => {
        if (!req.url || req.url === "about:blank" || req.url.startsWith("data:") || !/^https?:/i.test(req.url)) return true;
        if (req.isTopFrame === false) return true;
        void Linking.openURL(req.url);
        return false;
      }}
    />
  );
}
