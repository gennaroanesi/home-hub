// Press and hold a chat message (Janet): Copy, Select text, Share.
//
// Copy uses expo-clipboard. Builds made before it was added have no
// clipboard module, so Copy falls back to the share sheet (which has Copy)
// until the next native build. Select text opens the message in a sheet
// where any part of it can be selected and copied with the iOS menu.

import { useState } from "react";
import { ActionSheetIOS, Alert, Modal, Platform, Pressable, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

async function copyText(text: string): Promise<void> {
  let Clipboard: typeof import("expo-clipboard") | null = null;
  try {
    Clipboard = require("expo-clipboard");
    await Clipboard!.setStringAsync(text);
    return;
  } catch {
    // No native clipboard in this build: the share sheet has Copy.
  }
  await Share.share({ message: text });
}

export function useMessageActions() {
  const [selecting, setSelecting] = useState<string | null>(null);

  function open(text: string) {
    const run = (i: number) => {
      if (i === 0) void copyText(text);
      if (i === 1) setSelecting(text);
      if (i === 2) void Share.share({ message: text });
    };
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions({ options: ["Copy", "Select text", "Share…", "Cancel"], cancelButtonIndex: 3 }, run);
    } else {
      Alert.alert("Message", undefined, [
        { text: "Copy", onPress: () => run(0) },
        { text: "Select text", onPress: () => run(1) },
        { text: "Share…", onPress: () => run(2) },
        { text: "Cancel", style: "cancel" },
      ]);
    }
  }

  const sheet = (
    <Modal visible={selecting != null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setSelecting(null)}>
      <SafeAreaView style={styles.screen} edges={["bottom"]}>
        <View style={styles.header}>
          <Text style={styles.title}>Select text</Text>
          <Pressable onPress={() => setSelecting(null)} hitSlop={12}>
            <Text style={styles.done}>Done</Text>
          </Pressable>
        </View>
        <Text style={styles.hint}>Press and hold to select, then Copy.</Text>
        <TextInput style={styles.text} value={selecting ?? ""} editable={false} multiline scrollEnabled />
      </SafeAreaView>
    </Modal>
  );

  return { open, sheet };
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#fff" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#ddd",
  },
  title: { fontSize: 16, fontWeight: "600" },
  done: { color: "#735f55", fontWeight: "600", fontSize: 15 },
  hint: { color: "#888", fontSize: 12, paddingHorizontal: 16, paddingTop: 10 },
  text: { flex: 1, fontSize: 16, lineHeight: 22, color: "#222", padding: 16, textAlignVertical: "top" },
});
