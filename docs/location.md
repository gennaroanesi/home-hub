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
  their latest position (overwritten every report: no trail is kept) and
  whether they share. `set_location_sharing` off forgets all of it.
- **Visits** (`homeLocationEvent`): ENTER / EXIT a place, kept 30 days
  (DynamoDB TTL on `expiresAt`), read by person + time
  (`listHomeLocationEventByPersonIdAndAt`).

## How the phone reports (mobile/lib/location-tracking.ts)

Nothing polls. Sharing on asks iOS for "Always" location, then:

1. **Geofences**: iOS watches up to 20 places (the closest to the phone,
   `placesToWatch`) and wakes the app (even closed) on crossing one; the app
   sends the crossing at once with its last known position.
2. **Positions**: `startLocationUpdatesAsync` at Balanced accuracy, every
   250 m of movement, paused by iOS when still (plus iOS's significant-change
   wake-ups). The app sends one at most every 5 minutes unless it moved 1 km.

Both go through `report_location` (only for the signed-in person, from the
app). The server applies them with `applyReport` (lib/location.ts):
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
