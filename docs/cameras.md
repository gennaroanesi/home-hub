# Cameras (doorbell events)

Status: v1, 2026-12-06. Front door first; any Unifi Protect camera Home
Assistant sees works the same way.

## What it does

Home Assistant tells Home Hub when Unifi Protect sees something at a
camera (a ring, a person, a package, a vehicle). Home Hub then:

1. takes the camera's current frame from Home Assistant
   (`/api/camera_proxy/<camera>`, over Nabu Casa with the agent's
   `HASS_TOKEN`) and stores it under `home/cameras/events/<day>/`;
2. looks for a face: first among the household's enrolled faces (the
   photos collection, `/admin/faces`), then among visitors (their own
   Rekognition collection, `home-hub-visitors`, which never mixes with
   photos);
3. saves a `homeCameraEvent` ("📦 Package at Front door · UPS driver");
4. pushes a notification to the household's phones when it's worth one
   (`shouldNotify`, lib/cameras.ts): rings and packages always, people unless
   they're from the household or a named visitor who doesn't need
   announcing, never vehicles / animals / motion; one per visit (3 minutes
   quiet per camera and person; a ring after a "person" still goes out).
   Muting: add `camera` to a person's `mutedPushKinds`.

Pages: web Home → Cameras (`/cameras`, `?event=` opens one, `?tab=visitors`),
phone More → Home → Cameras. Janet / the API / `hh`: `list_camera_events`,
`list_camera_visitors`, `update_camera_visitor`, `merge_camera_visitors`,
`camera_visitor_is_person`, `delete_camera_event`, `delete_camera_visitor`.

Visitors match one of their faces at 85% similarity (`VISITOR_MATCH`; the
household's enrolled faces need 90, `FACE_MATCH`). The same person split into
two visitors is merged with "Same person as" on the visitor card
(`merge_camera_visitors`: faces, days and events move over); picking someone
we know there (`camera_visitor_is_person`) enrolls up to 3 of the visitor's
snapshots (single faces first) as that person's face (`homePersonFace`, in the
photos collection), so the cameras and photos recognize them, and moves the
events to them.

The photos collection (`home-hub-faces`) and the visitors one are never
deleted with their stack (no `onDelete` on the custom resources): the photos
one was once recreated empty (2026-10-26), losing every enrolled face, so
nobody was recognized. `rebuild_face_collection` puts faces back: it indexes
each photo whose faces are gone again, gives each old face the new one its box
covers (`matchBoxes`, lib/ops/face-collection.ts) and points every
`homePersonFace` / `homePhotoFace` row at the new FaceId; it runs in the
background on the agent Lambda, starting itself again until done, and leaves
faces still there alone (`dryRun` counts what's missing).

## Checking Unifi's detection

Unifi sometimes says "person" when nobody's there (headlights, shadows,
plants at night), and the picture is taken a moment after the detection, so
someone walking past may be gone. For a person, vehicle or animal, the
snapshot goes through Rekognition's object labels (DetectLabels, about
$0.001 a picture): with none of the expected labels (a face counts as a
person) the event is saved as "Nothing seen", sends no notification and is
hidden from lists unless you pick the "Nothing seen" chip
(`list_camera_events` `unconfirmed: "show"`). Rings and packages are never
second-guessed. What the picture had is on the event ("In the picture:
Plant 96%, Porch 91%"). Rules: `confirmDetection`, lib/cameras.ts.

Fewer false detections in the first place: Protect's detection zones (leave
out the street) and sensitivity, per camera.

## What's kept, and for how long

| What | Kept |
|---|---|
| Events and their snapshots | 90 days |
| An unknown visitor's face | 30 days after their last visit |
| A visitor seen on 3+ different days within 30 days (FREQUENT) | until named or forgotten |
| A named visitor (NAMED, e.g. "UPS driver", optionally a contact / business) | until forgotten |

Purging happens as events come in (`purgeOldCameraData`, lib/ops/cameras.ts),
so with no events nothing new is collected either. Forgetting a visitor
deletes their faces from Rekognition and their photo; their past events stay
as "Unknown". A FREQUENT or NAMED visitor gets a photo of their own under
`home/cameras/visitors/` (event snapshots go after 90 days). Every visitor,
unknown ones too, gets another face angle on later visits (up to 8), which
makes matching better.

Video stays in Protect; Home Hub only keeps the one frame.

## Setup

### 1. An API key for Home Assistant

```sh
AWS_PROFILE=amplify-dev npm run api-clients -- add home-assistant --sender <a household member> --note "doorbell events"
```

It prints the key once. In Home Assistant's `secrets.yaml`:

```yaml
home_hub_auth: "Bearer <the key>"
```

### 2. The REST command and the automation

Check your entity names in Home Assistant (Settings → Devices → the
doorbell). Unifi Protect usually names them like these; the doorbell ring
is an `event.` entity, detections are `binary_sensor.…_detected`, and a G4
Doorbell Pro has a separate package camera.

In `configuration.yaml` (REST commands can't go in automations.yaml):

```yaml
rest_command:
  home_hub_camera_event:
    url: "https://home.cristinegennaro.com/api/v1/tools/record_camera_event"
    method: POST
    headers:
      Authorization: !secret home_hub_auth
    content_type: "application/json"
    payload: >-
      {"camera": "{{ camera }}", "kind": "{{ kind }}", "name": "{{ name }}",
       "occurredAt": "{{ occurredAt | default('') }}",
       "attributes": {{ (attributes | default({})) | tojson }}}
    timeout: 30
```

`occurredAt` is when Home Assistant saw the detection (without it, the
time the call reaches Home Hub, a second or two later). The picture is
picked from Unifi Protect's recording through HA's
`/api/unifiprotect/snapshot/…` view (the UniFi Protect config entry is
looked up once with the HA token, which must be an admin's; else set
`HASS_PROTECT_NVR_ID` in the Amplify build env to the entry id). First the
frame `EVENT_DELAY_MS` (1 s) before HA's report, when Unifi saw it: if it
shows a face (people, rings) or what Unifi saw (packages, vehicles,
animals), that's the picture. Else a frame a second from 14 seconds before
that moment to 3 after (measured on 13 events: the best frame was within a
second of the report in 7, up to 15 s before in the rest) is checked
(vehicles and animals stop at the first that shows one), the best 3 get a
face search, and the one kept is an
enrolled face first, then the biggest face, then the clearest and biggest
person (box, car), then the closest to the moment (`pickFrame`,
lib/cameras.ts). People are found with Rekognition's PPE detection, not
labels (labels miss people on the wide lens); someone under 0.5% of the
picture is a passer-by far away and doesn't confirm a detection.
`reanalyze_camera_event` looks at a stored event again with the current
rules and replaces its snapshot (no notification; no recording, no change).
`sample_camera_frames` (API / `hh`) scores every frame
around an event, to tune `EVENT_DELAY_MS`. The API answers HA as soon as the event is
saved; the frames are read in a second, asynchronous run of the agent
Lambda (`analyzeCameraEvent`), so the notification comes about 10 seconds
after the event. When the recording can't be read, the live frame is used
and the event's problem says why.

`attributes` carries the trigger's Home Assistant attributes (Unifi's
`event_id`, `event_score`…); they're kept on the event (secrets and links
dropped) and shown under "Home Assistant details" in its window.

At the end of `automations.yaml` (the list format the automation editor
writes; `id` just has to be unique):

```yaml
- id: 'home_hub_doorbell_events'
  alias: 'Home Hub: doorbell events'
  description: 'Sends doorbell rings and detections to Home Hub (Cameras)'
  triggers:
  - trigger: state
    entity_id: event.front_door_doorbell
    id: ring
  - trigger: state
    entity_id: binary_sensor.front_door_person_detected
    to: 'on'
    id: person
  - trigger: state
    entity_id: binary_sensor.front_door_package_detected
    to: 'on'
    id: package
  - trigger: state
    entity_id: binary_sensor.front_door_vehicle_detected
    to: 'on'
    id: vehicle
  conditions:
  # The ring entity also changes when it comes back from unavailable.
  - condition: template
    value_template: >-
      {{ trigger.id != 'ring' or (trigger.from_state is not none
         and trigger.from_state.state != 'unavailable'
         and trigger.to_state.attributes.event_type == 'ring') }}
  actions:
  - action: rest_command.home_hub_camera_event
    metadata: {}
    data:
      camera: "{{ 'camera.front_door_package_camera' if trigger.id == 'package' else 'camera.front_door_high_resolution_channel' }}"
      kind: '{{ trigger.id }}'
      name: Front door
      occurredAt: '{{ trigger.to_state.last_changed.isoformat() }}'
      attributes: '{{ dict(trigger.to_state.attributes) }}'
  mode: queued
  max: 10
```

Then Developer tools → YAML → Check configuration, and restart Home
Assistant (a new `rest_command` needs a restart; the automation alone only
needs Reload automations).

Without a package camera, use the main camera for every kind. More cameras:
add their triggers and pick the camera by trigger (or one automation per
camera).

### 3. Test it

Ring the doorbell, or from Developer tools → Actions run
`rest_command.home_hub_camera_event` with
`{camera: camera.front_door_high_resolution_channel, kind: ring, name: Front door}`.
The event shows on `/cameras` with its snapshot, and the phones get a push.
`hh record_camera_event --camera camera.… --kind ring --yes` does the same
from a terminal.

## How it's built

- Rules (pure): lib/cameras.ts: kinds, the 3-days-in-30 rule, notification
  rules, summaries, how long things are kept.
- Ops: lib/ops/cameras.ts (record, lists, naming), deletes in
  lib/ops/deletes.ts (`removeCameraEvent`, `removeCameraVisitor`).
- Lambda side: lib/camera-services.ts (`ctx.cameras`): Home Assistant
  snapshot, Rekognition searches, Expo push. The agent Lambda (which runs
  API calls) has all of it; the ops Lambda (web / phone) only deletes
  visitor faces.
- Models: `homeCameraEvent` (month + occurredAt index, newest first, raw
  GraphQL), `homeCameraVisitor`.
- IAM (backend.ts): the agent may search the photos collection (read only)
  and search / index / delete in the visitors one; both Lambdas read, write
  and delete under `home/cameras/`. Snapshots reach the apps as signed
  `/api/d` links (`home/cameras/` is in `APP_LINK_PREFIXES`); the hosting
  compute role must be able to read `home/cameras/*` like the other `home/`
  prefixes it serves.
