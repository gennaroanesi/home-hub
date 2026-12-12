// Settings, the native twin of /admin/settings: the household timezone
// (the singleton homeSettings row; reminder times, the daily summary and
// anything household-wide read it) and the WhatsApp card (bot health,
// restart, re-link QR, household group: WhatsappHealthCard).

import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { getClient } from "../../../lib/amplify";
import { ScreenHeader } from "../../../components/ScreenHeader";
import { WhatsappHealthCard } from "../../../components/WhatsappHealthCard";
import { HaHealthCard } from "../../../components/HaHealthCard";
import { formStyles } from "../../../components/person-form-styles";
import { ACCENT, fs } from "../../../components/finance/ui";
import { useChipSearch } from "../../../components/ChipSearch";
import { HOUSEHOLD_TIMEZONES, isValidTimezone, timeInZoneLabel } from "../../../../lib/household-settings";

export default function Settings() {
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [saved, setSaved] = useState("America/Chicago");
  const [tz, setTz] = useState("America/Chicago");
  const [custom, setCustom] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await getClient().models.homeSettings.list();
      const row = data?.[0] ?? null;
      setSettingsId(row?.id ?? null);
      if (row?.householdTimezone) {
        setSaved(row.householdTimezone);
        setTz(row.householdTimezone);
        setCustom(!HOUSEHOLD_TIMEZONES.includes(row.householdTimezone));
      }
    } catch (err: any) {
      Alert.alert("Couldn't load settings", err?.message ?? String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (!isValidTimezone(tz)) return Alert.alert("Invalid timezone", `"${tz}" is not a recognized IANA timezone.`);
    setSaving(true);
    try {
      const client = getClient();
      const { errors } = settingsId
        ? await client.models.homeSettings.update({ id: settingsId, householdTimezone: tz.trim() })
        : await client.models.homeSettings.create({ householdTimezone: tz.trim() });
      if (errors?.length) throw new Error(errors[0].message);
      await load();
      Alert.alert("Settings saved");
    } catch (err: any) {
      Alert.alert("Save failed", err?.message ?? String(err));
    } finally {
      setSaving(false);
    }
  }

  const { box, shown } = useChipSearch(HOUSEHOLD_TIMEZONES, (z) => z, (z) => z === tz);
  const dirty = tz.trim() !== saved;

  return (
    <SafeAreaView style={fs.screen} edges={["top"]}>
      <ScreenHeader title="Settings" />
      <ScrollView
        contentContainerStyle={fs.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshKey((k) => k + 1);
              setRefreshing(false);
            }}
          />
        }
      >
        <View style={fs.card}>
          <Text style={fs.cardTitle}>Household timezone</Text>
          <Text style={fs.muted}>
            Used for reminder times, the daily summary and anywhere the household's "local time" matters. Reminders for one person use their own timezone if set.
          </Text>
          {loading ? (
            <ActivityIndicator />
          ) : (
            <>
              {custom ? (
                <TextInput
                  style={formStyles.input}
                  value={tz}
                  onChangeText={setTz}
                  placeholder="IANA timezone, e.g. America/Chicago"
                  placeholderTextColor="#aaa"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
              ) : (
                <>
                  {box}
                  <View style={formStyles.chipRow}>
                    {shown.map((z) => {
                      const on = z === tz;
                      return (
                        <Pressable key={z} onPress={() => setTz(z)} style={[formStyles.chip, on && formStyles.chipOn]}>
                          <Text style={[formStyles.chipText, on && formStyles.chipTextOn]}>{z}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              )}
              <Pressable onPress={() => setCustom((v) => !v)} hitSlop={6}>
                <Text style={fs.link}>{custom ? "Pick from the common list" : "Enter a custom IANA timezone"}</Text>
              </Pressable>
              <Text style={fs.muted}>Time there now: {timeInZoneLabel(tz)}</Text>
              <Pressable
                onPress={save}
                disabled={saving || !dirty}
                style={({ pressed }) => [
                  { alignSelf: "flex-end", backgroundColor: ACCENT, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 8 },
                  (pressed || saving || !dirty) && fs.pressed,
                ]}
              >
                {saving ? <ActivityIndicator color="#fff" /> : <Text style={{ color: "#fff", fontWeight: "600" }}>Save</Text>}
              </Pressable>
            </>
          )}
        </View>

        <WhatsappHealthCard key={refreshKey} />
        <HaHealthCard key={`ha-${refreshKey}`} />
      </ScrollView>
    </SafeAreaView>
  );
}
