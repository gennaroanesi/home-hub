# Location

Where the household's people are, from the Home Hub phone app. Web `/places`,
phone More → Places, Janet's `where_is`.

## Pieces

- **Places** (`homePlace`): a name, a kind (home / work / care / school /
  store / gym / family / other), a center and a radius (default 150 m, 50 –
  2000). Added on either page by searching an address or a store
  (`lib/geocode.ts`, OpenStreetMap; results near the point / phone first) or
  "where I am now". Ops `list_places`, `save_place`, `delete_place` (anyone
  at a deleted place becomes "away").
- **Where each person is** (`homePersonLocation`, id = the person's id): the
  place they're at and since when, else the last place they left and when,
  their latest position (overwritten every report) and whether they share. `set_location_sharing` off forgets all of it.
- **Trail** (opt-in, `homeLocationPoint`): only when the person picks
  "Keep my trail" 7 / 30 / 90 days on their phone (`set_location_trail`;
  `homePersonLocation.trailDays`, off by default). Every position the phone
  gets is kept that many days (TTL on `expiresAt`); Off or pausing sharing
  deletes it. Read with `get_location_trail` (one person's day: points,
  visits, km, and with `at` where they were then), drawn on a map by
  `lib/trail-map.ts` (Leaflet + OpenStreetMap tiles from CDNs, an iframe on
  the web, a WebView on the phone): web /places "Day" (`?trail=<personId>&day=`),
  phone More → Places.
- **Visits** (`homeLocationEvent`): ENTER / EXIT a place, kept 30 days
  (DynamoDB TTL on `expiresAt`), read by person + time
  (`listHomeLocationEventByPersonIdAndAt`).

## How the phone reports (mobile/lib/location-tracking.ts)

Nothing polls. Sharing on asks iOS for "Always" location, then:

1. **Geofences**: iOS watches up to 20 places (the closest to the phone,
   `placesToWatch`) and wakes the app (even closed) on crossing one; the app
   sends the crossing at once with its last known position.
2. **Positions**: `startLocationUpdatesAsync` (`startPositionUpdates`): at
   Balanced accuracy every 250 m of movement (iOS may pause them), or, for
   someone keeping a trail, never paused: Balanced every 100 m while at a saved
   place (the place from the last report or geofence crossing, `setAtPlace`)
   and High accuracy every 50 m once away, with iOS's blue location indicator
   (a drive still stopped ~10 s after the app left the screen without it: iOS
   keeps background fixes coming to an app showing it even when it treats the
   permission as While Using). iOS keeps the app running in the
   background only for updates started while the app was open and never
   paused; updates started from a background wake (a geofence exit) last about
   10 seconds, which drew a drive as a burst every 5 minutes (the
   significant-change wakes). So the mode is switched on the running session
   (expo-location only updates its options) and the app restarts them on open.
   If iOS ends the app (memory, a reboot), the trail is patchy until it's next
   opened. The app sends one at most every 5
   minutes unless it moved 1 km. The day map draws a stretch with no positions
   (over 3 minutes and 1 km) as a thin dashed line (`trailSegments`).

Both go through `report_location` (only for the signed-in person, from the
app). With a trail, the position task holds every fix (AsyncStorage, up to
1000) and sends them with the next report (`trail`); the server keeps the
precise, new, non-repeated ones (`trailToKeep`) and the reply's `trailDays`
tells the phone whether to keep collecting. The server applies them with `applyReport` (lib/location.ts):
crossings oldest first, stale and repeated ones ignored (so a report can be
resent; unsent crossings wait in AsyncStorage), arriving somewhere leaves the
previous place, and the position catches a crossing iOS missed (inside a
place → arrive; clearly outside the current one → leave; fixes worse than
500 m never move anyone). The tasks are defined when the bundle loads
(app/_layout.tsx imports the module), and on every app open
`resumeTracking` re-picks the watched places and sends a fresh position.

expo-location / expo-task-manager are native: the app checks
`locationSupported()` so JS that reaches an older build by OTA doesn't crash.

## Reading it

`where_is` (web, phone, Janet, the API): per household member, a one-line
`text` ("At Work since 9:02 AM", "Left Work at 5:42 PM (12 min ago) · last
update 3 min ago"), the place, the latest position with a maps link, and for
one person their visits of the last `days`. Never in a group chat; someone
who paused shows as not sharing.

## Next

- Arrival reminders: a reminder timed "on arriving at a place"
  (`relativeTo: PLACE`), e.g. the store's shopping list at Target.
- A fresh position on demand: a silent push asking the phone to report when
  someone asks and the last position is old.

## Battery log

Every report from the phone carries `diag` (mobile/lib/location-tracking.ts
`diagnostics`): the collection mode (`rough` / `place` / `moving`), what sent
it (`position`, `geofence`, `open`, `start`), the battery level, state and Low
Power Mode (expo-battery; null on builds without it), the fixes iOS handed the
app since the last report, and the app's runtime / update, the iOS permission (`always` / `whenInUse`), the
app state (active / background) and whether the updates were running. `report_location`
saves it as a `homeLocationLog` row (kept 30 days, best effort: a report never
fails over its log). `get_location_log` (caller by default, or `personName`;
`days` up to 30) returns the rows and, per mode, the battery used per hour
while unplugged and fixes per hour (`batteryUsage`, lib/location.ts: each
stretch between two reports counts for the earlier one's mode; stretches over
12 h, charging or a rising level are left out of the battery figures).

