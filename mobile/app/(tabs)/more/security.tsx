// Security, the native twin of /security: each active person's Duo Mobile
// link (homePersonAuth), which Janet uses to ask for a Duo Push before she
// releases a sensitive document. Linking checks the username with Duo first
// (/api/security/duo-preauth); unlinking deletes the row.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../lib/amplify";
import { postWebJson } from "../../../lib/web-api";
import { ScreenHeader } from "../../../components/ScreenHeader";
import { formStyles } from "../../../components/person-form-styles";
import { ACCENT, DANGER, fs } from "../../../components/finance/ui";
import { listAllPages } from "../../../../lib/list-all";
import type { Schema } from "../../../../amplify/data/resource";

type Person = Schema["homePerson"]["type"];
type PersonAuth = Schema["homePersonAuth"]["type"];

export default function Security() {
  const [people, setPeople] = useState<Person[]>([]);
  const [auths, setAuths] = useState<PersonAuth[]>([]);
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const client = getClient();
    try {
      const [p, a] = await Promise.all([listAllPages<Person>(client.models.homePerson, { limit: 100 }), listAllPages<PersonAuth>(client.models.homePersonAuth, { limit: 100 })]);
      setPeople(p.filter((x) => x.active).sort((x, y) => x.name.localeCompare(y.name)));
      setAuths(a);
    } catch (err: any) {
      Alert.alert("Couldn't load security data", err?.message ?? String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const authByPerson = useMemo(() => new Map(auths.filter((a) => a.personId).map((a) => [a.personId, a])), [auths]);

  async function link(person: Person) {
    const username = (drafts[person.id] ?? "").trim();
    if (!username) return Alert.alert("Enter a Duo username first");
    setSavingId(person.id);
    try {
      // Checked against Duo before saving: catches typos and missing enrollments.
      const pre = await postWebJson<{ ok: boolean; reason?: string; note?: string }>("/api/security/duo-preauth", { username });
      if (!pre.ok) return Alert.alert("Duo preauth failed", pre.reason ?? "Username not recognized by Duo");
      const { errors } = await getClient().models.homePersonAuth.create({ personId: person.id, duoUsername: username, enrolledAt: new Date().toISOString() });
      if (errors?.length) throw new Error(errors[0].message);
      setDrafts((prev) => ({ ...prev, [person.id]: "" }));
      await load();
      Alert.alert(`Linked ${person.name}`, pre.note);
    } catch (err: any) {
      Alert.alert("Link failed", err?.message ?? String(err));
    } finally {
      setSavingId(null);
    }
  }

  function unlink(person: Person, auth: PersonAuth) {
    Alert.alert(`Unlink Duo for ${person.name}?`, undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Unlink",
        style: "destructive",
        onPress: async () => {
          setSavingId(person.id);
          const { errors } = await getClient().models.homePersonAuth.delete({ id: auth.id });
          setSavingId(null);
          if (errors?.length) return Alert.alert("Unlink failed", errors[0].message);
          await load();
        },
      },
    ]);
  }

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader title="Security" />
      <ScrollView contentContainerStyle={fs.body} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl refreshing={false} onRefresh={load} />}>
        <View style={[fs.card, { backgroundColor: "#f6f1ee" }]}>
          <Text style={fs.text}>
            To get sensitive documents from Janet on WhatsApp, each household member links their Duo Mobile account. When Janet needs to release a document you
            get a Duo Push; tap Approve to unlock it.
          </Text>
          <Text style={[fs.text, { fontWeight: "600" }]}>Setup</Text>
          <Text style={fs.text}>
            1.{" "}
            <Text style={fs.link} onPress={() => void Linking.openURL("https://duo.com")}>
              duo.com
            </Text>{" "}
            account (the free plan covers 10 users).{"\n"}2. In the Duo admin panel, create a user for each household member.{"\n"}3. Each person installs Duo Mobile
            and enrolls with the QR code emailed to them.{"\n"}4. Here, enter each person's Duo username and Link.
          </Text>
        </View>

        {loading ? (
          <ActivityIndicator />
        ) : people.length === 0 ? (
          <Text style={fs.empty}>No active people. Add household members first.</Text>
        ) : (
          people.map((person) => {
            const auth = authByPerson.get(person.id) ?? null;
            const busy = savingId === person.id;
            return (
              <View key={person.id} style={fs.card}>
                <Text style={fs.cardTitle}>
                  {person.emoji ?? "👤"} {person.name}
                </Text>
                {auth ? (
                  <View style={fs.rowBetween}>
                    <View style={{ flex: 1 }}>
                      <Text style={fs.text}>
                        Linked: <Text style={{ fontWeight: "600" }}>{auth.duoUsername}</Text>
                      </Text>
                      {!!auth.enrolledAt && <Text style={fs.muted}>Enrolled {new Date(auth.enrolledAt).toLocaleDateString()}</Text>}
                    </View>
                    <Pressable onPress={() => unlink(person, auth)} disabled={busy} hitSlop={8} style={{ flexDirection: "row", gap: 4, alignItems: "center" }}>
                      {busy ? <ActivityIndicator size="small" /> : <Ionicons name="unlink-outline" size={16} color={DANGER} />}
                      <Text style={{ color: DANGER, fontWeight: "600" }}>Unlink</Text>
                    </Pressable>
                  </View>
                ) : (
                  <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                    <TextInput
                      style={[formStyles.input, { flex: 1 }]}
                      placeholder="Duo username"
                      placeholderTextColor="#aaa"
                      autoCapitalize="none"
                      autoCorrect={false}
                      value={drafts[person.id] ?? ""}
                      onChangeText={(v) => setDrafts((prev) => ({ ...prev, [person.id]: v }))}
                      editable={!busy}
                    />
                    <Pressable onPress={() => void link(person)} disabled={busy} style={({ pressed }) => [{ backgroundColor: ACCENT, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 8 }, (pressed || busy) && fs.pressed]}>
                      {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ color: "#fff", fontWeight: "600" }}>Link</Text>}
                    </Pressable>
                  </View>
                )}
              </View>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
