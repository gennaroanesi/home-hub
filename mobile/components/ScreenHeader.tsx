// The header of a pushed More screen: back chevron, title, and buttons on
// the right (HeaderButton from finance/ui fits). Like FinanceHeader without
// the hide-amounts eye, for screens that show no money.

import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";

const ACCENT = "#735f55";

export function ScreenHeader({ title, right }: { title: string; right?: React.ReactNode }) {
  return (
    <View style={styles.header}>
      <Pressable onPress={() => (router.canGoBack() ? router.back() : router.replace("/more" as any))} style={styles.backBtn} hitSlop={10} accessibilityLabel="Back">
        <Ionicons name="chevron-back" size={26} color={ACCENT} />
      </Pressable>
      <Text style={styles.heading} numberOfLines={1}>
        {title}
      </Text>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4, gap: 4 },
  backBtn: { padding: 4 },
  heading: { fontSize: 28, fontWeight: "600", flex: 1 },
});
