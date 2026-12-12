import { type ClientSchema, a, defineData } from "@aws-amplify/backend";
import { homeAgent } from "../functions/agent/resource";
import { recurringTasks } from "../functions/recurring-tasks/resource";
import { faceDetector } from "../functions/face-detector/resource";
import { retroactiveFaceMatch } from "../functions/retroactive-face-match/resource";
import { hassSync } from "../functions/hass-sync/resource";
import { reminderSweep } from "../functions/reminder-sweep/resource";
import { icsSync } from "../functions/ics-sync/resource";
import { calendarPush } from "../functions/calendar-push/resource";
import { postConfirmUser } from "../auth/post-confirmation/resource";
import { setPersonGroups } from "../functions/set-person-groups/resource";
import { mergePeople } from "../functions/merge-people/resource";
import { taskOccurrenceAction } from "../functions/task-occurrence-action/resource";
import { wardrobeSuggest } from "../functions/wardrobe-suggest/resource";
import { ops } from "../functions/ops/resource";
import { wardrobeTryOn } from "../functions/wardrobe-try-on/resource";
import { financeSync } from "../functions/finance-sync/resource";
import { paycheckProcessor } from "../functions/paycheck-processor/resource";
import { invoiceProcessor } from "../functions/invoice-processor/resource";

// Reusable location shape for trips, days, and events
const locationCustomType = a.customType({
  city: a.string(),
  country: a.string(),
  latitude: a.float(),
  longitude: a.float(),
  timezone: a.string(),
  // Optional airport code for flight legs. Accepts whatever the user gives
  // us — ICAO (KAUS), IATA (AUS), or private field codes (TX99). No
  // validation; stored as-entered.
  airportCode: a.string(),
});

// Owner-only access: the row's ownerUsername (Cognito username) is the only
// login that can read or change it. Verified in the sandbox, see
// docs/inventory-specialized.md section 4.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ownerOnly = (allow: any) => [allow.ownerDefinedIn("ownerUsername").identityClaim("username")];

// Base fields of an inventory item, shared by homeInventoryItem (the
// household's) and homePrivateInventoryItem (owner-only types: firearms,
// ammo). docs/inventory-specialized.md.
const inventoryItemFields = {
  name: a.string().required(),
  categoryId: a.id(), // FK → homeInventoryCategory.id
  // DRAFT = identified (e.g. by Janet from a photo) but not yet
  // confirmed; approving moves it to draftStatus (default OWNED).
  status: a.enum(["DRAFT", "WISHLIST", "OWNED", "SOLD", "GIVEN_AWAY"]),
  draftStatus: a.enum(["OWNED", "WISHLIST"]),
  // Whose it is (FK → homePerson.id). Null = shared by the household.
  ownerPersonId: a.id(),
  // For the baby on the way (FK → homePregnancy.id).
  pregnancyId: a.id(),
  // A pet's things — food, meds, toys, crate (FK → homePet.id).
  petId: a.id(),
  brand: a.string(),
  quantity: a.integer().default(1),
  // Which room it's in (FK → homeRoom.id); `location` is the
  // free-text detail within it ("top shelf, gray box").
  roomId: a.id(),
  location: a.string(),
  // Free-form grouping across categories: "nursery", "feeding", "bath".
  tags: a.string().array(),
  notes: a.string(),
  url: a.url(), // product / registry link
  // Wishlist fields.
  priority: a.enum(["MUST_HAVE", "NICE_TO_HAVE"]),
  neededBy: a.date(),
  estimatedPrice: a.float(), // per unit, USD
  // Acquisition.
  acquiredVia: a.enum(["PURCHASED", "GIFT", "HAND_ME_DOWN"]),
  giftFrom: a.string(),
  vendor: a.string(),
  acquiredAt: a.date(),
  pricePaid: a.float(), // per unit, USD
  // The purchase receipt (FK → homeInvoice.id); one invoice can cover
  // several items. delete_invoice clears it.
  invoiceId: a.id(),
  // Disposal (SOLD / GIVEN_AWAY).
  disposedAt: a.date(),
  priceSold: a.float(),
  barcode: a.string(),
  // Photos (S3 keys) — e.g. the WhatsApp photo the item was
  // identified from. Rendered via lib/image-loader photoUrl().
  imageKeys: a.string().array(),
  createdBy: a.string(),
  // Installed on / belongs to another item (FK → the same table's id): an
  // optic on a rifle, pickups in a guitar. The parent lists its parts.
  parentItemId: a.id(),
  // Set on rows copied from another system, so an import can be re-run:
  // "gennaroanesi:<inventoryItem id>".
  importedFrom: a.string(),
};

const schema = a
  .schema({
    // ── Person ──────────────────────────────────────────────────────────
    // Everyone the app knows about: household members (app users, the
    // `home-users` group; managed on /admin/people) and the contact book
    // (friends, family, anyone tagged in photos; /contacts). One table so
    // faces, birthdays and documents keep pointing at the same row when a
    // contact is later invited. Tasks/events/days reference these.
    homePerson: a
      .model({
        name: a.string().required(),
        color: a.string(), // hex color for UI
        defaultTimezone: a.string(),
        emoji: a.string(),
        // Birthday (YYYY-MM-DD). The year is optional in spirit: store 1900
        // when unknown and the week planner shows no age.
        birthday: a.date(),
        active: a.boolean().default(true),
        // Cognito username (= sub UUID for our pool) for the user
        // this row represents. Null for people we track but who don't
        // log in (kids, extended family, pets). Set automatically by
        // the post-confirm-user Lambda when a new Cognito user signs
        // up, or by the admin "Link" action when joining a fresh
        // sign-up to a pre-existing face-tag row.
        //
        // Important: presence of this field no longer implies
        // "household member". That's now driven by `groups` —
        // someone we invited as a friend will have a cognitoUsername
        // but won't be in the home-users group.
        cognitoUsername: a.string(),
        // Cognito groups the user belongs to ("home-users", "admins",
        // future "friends", etc.). Cached from Cognito for fast UI
        // filtering — the source of truth is still the Cognito user
        // pool. Kept in sync by the setPersonGroups admin mutation,
        // which writes to Cognito IDP and mirrors the result here.
        groups: a.string().array(),
        // Email attribute mirrored from Cognito. Lets the post-confirm
        // Lambda match a fresh sign-up to a pre-existing face-tag row
        // by exact email before falling back to fuzzy name match.
        email: a.email(),
        // E.164 phone number (e.g. +12125551234) used to DM this person via
        // the WhatsApp bot. Null = person only receives household/group messages.
        phoneNumber: a.string(),
        // Per-person notification channel preferences. Both default
        // to true; flip to false to mute that channel for personal
        // messages. Group/household messages still fan out to
        // anyone with the channel enabled — opting out of push
        // means push notifications skip you even on group sends.
        notifyWhatsApp: a.boolean().default(true),
        notifyPush: a.boolean().default(true),
        // Show this person in finance pickers and lists (paycheck person,
        // account owners, contributors) even without a login, e.g. a kid
        // with a 529 / custodial account. Household members with a login
        // always show. See financePeople in lib/finance/ledger.ts.
        showInFinance: a.boolean(),
        // What they take part in (lib/person-features.ts): WORK, CARE,
        // FINANCE, WARDROBE, CHORES, BOTH. Null = defaults from the login;
        // saved from the profile's Features section ([] = none).
        features: a.string().array(),
        // Per-kind push opt-outs. `notifyPush` is the master kill switch;
        // this array carries exceptions for individual notification kinds
        // ("daily_summary", "reminder", …). Empty = receive everything
        // that `notifyPush=true` would normally deliver. New kinds added
        // over time default ON for existing users and require an opt-out
        // here to mute.
        mutedPushKinds: a.string().array(),
        // Home Assistant device_tracker entity for this person's phone
        // (e.g. "device_tracker.gennaro_iphone"). Populated by Unifi
        // integration. Used by the v2 risk matrix to detect whether an
        // action is being requested from home wifi.
        homeDeviceTrackerEntity: a.string(),
        // Contact book: which circle they're in (lib/people.ts CIRCLES:
        // FAMILY, FRIEND, WORK, OTHER) and free-form notes. How people
        // relate to each other is homePersonRelationship.
        circle: a.string(),
        notes: a.string(),
        // Profile picture: S3 key under home/people/ (save_contact stores it).
        photoKey: a.string(),
      })
      .authorization((allow) => [
        allow.group("home-users"),
        // Post-confirmation Lambda + future setPersonGroups /
        // mergePeople admin lambdas reach this model via IAM. The
        // schema-level allow.resource grants aren't enough on their
        // own (see the comment on homePersonFace).
        allow.authenticated("identityPool"),
      ]),

    // ── Person relationships ────────────────────────────────────────────
    // How two people relate: one row per pair, read as "personId is
    // <kind> of relatedPersonId"; the inverse is derived (lib/
    // relationships.ts), never stored. Kinds are neutral (PARENT, SPOUSE,
    // …); label / inverseLabel hold each side's word ("mother", "son").
    homePersonRelationship: a
      .model({
        personId: a.id().required(),
        relatedPersonId: a.id().required(),
        kind: a.string().required(),
        label: a.string(),
        inverseLabel: a.string(),
      })
      .authorization((allow) => [
        allow.group("home-users"),
        // mergePeople rewrites both ids (see homePerson's comment).
        allow.authenticated("identityPool"),
      ]),

    // ── Business ────────────────────────────────────────────────────────
    // The contact book's businesses and service people: the appliance
    // repair guy, the mechanic, the vet's groomer. Shown under Contacts →
    // Businesses next to homeHealthProvider rows, which stay their own
    // model because visits point at them. category: lib/businesses.ts.
    homeBusiness: a
      .model({
        name: a.string().required(), // "Austin Appliance Repair" or "Mike (dishwasher)"
        category: a.string(),
        // What they do for us, free text: "Fixed the dishwasher pump".
        service: a.string(),
        contactName: a.string(),
        phone: a.string(),
        email: a.string(),
        website: a.string(),
        address: a.string(),
        // When we last used them, for "who did we use last time".
        lastUsedOn: a.date(),
        notes: a.string(),
        active: a.boolean().default(true),
      })
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Pet ─────────────────────────────────────────────────────────────
    // Household pet profile. Designed for multiple pets even though
    // we typically have one — the medication / vaccine tables join
    // back through petId. Photos are deferred until the photos
    // phase; for now we display a species-based emoji on rows.
    homePet: a
      .model({
        name: a.string().required(),
        species: a.enum(["DOG", "CAT", "OTHER"]),
        breed: a.string(),
        // Pure-date YYYY-MM-DD (parses without timezone games — same
        // convention homeTrip.startDate uses).
        dob: a.date(),
        color: a.string(),
        // Stored as a numeric string (no unit suffix), e.g. "12.3".
        // The mobile UI constrains entry to decimals and shows " lb"
        // alongside the input so the unit stays out of the stored
        // value. Schema stays flexible (string) in case we ever want
        // kg in the same row in the future.
        weight: a.string(),
        microchipId: a.string(),
        vetName: a.string(),
        vetPhone: a.string(),
        // Food — brand / amount / quirks. v1 is plain text; we'll
        // add structured feed schedules if it gets enough use.
        foodBrand: a.string(),
        foodNotes: a.string(),
        notes: a.string(),
        // Profile photo. Lives under home/pets/<uuid>.<ext> in the
        // shared cristinegennaro.com bucket; render via the same
        // CloudFront distribution as photos / attachments.
        photoS3Key: a.string(),
        active: a.boolean().default(true),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // ── PetMedication ──────────────────────────────────────────────────
    // Ongoing prescriptions / supplements for a homePet. State, not
    // events — one row per active or historical prescription. The
    // homeReminder system is what fires "give Dolce her pill at 8am"
    // on a schedule; this row is the rx record itself (dose, refills,
    // start/end). When a med ends or the vet stops it, flip
    // isActive=false rather than deleting so we keep history.
    homePetMedication: a
      .model({
        petId: a.id().required(),
        name: a.string().required(),
        dosage: a.string(), // "1/2 pill", "5 mg", etc.
        // Free-text schedule for now ("twice daily with food",
        // "every 3 days"). Reminders that fire on a clock live in
        // homeReminder; this is the human description.
        schedule: a.string(),
        purpose: a.string(),
        prescribedBy: a.string(),
        startDate: a.date(),
        endDate: a.date(), // null = ongoing
        refillsRemaining: a.integer(),
        lastRefillAt: a.date(),
        notes: a.string(),
        isActive: a.boolean().default(true),
      })
      .secondaryIndexes((index) => [index("petId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── PetVaccine ─────────────────────────────────────────────────────
    // Discrete vaccination event with a next-due reminder. Listed
    // most-recent-first on the pet detail screen, with rows whose
    // nextDueAt is approaching surfaced as warnings. Distinct from
    // medications — meds are state, vaccines are events.
    homePetVaccine: a
      .model({
        petId: a.id().required(),
        // Vaccine name as given by the vet ("Rabies", "DHPP",
        // "Bordetella", etc.). No enum — vet records vary.
        name: a.string().required(),
        administeredAt: a.date().required(),
        nextDueAt: a.date(),
        administeredBy: a.string(),
        batchNumber: a.string(),
        notes: a.string(),
      })
      .secondaryIndexes((index) => [index("petId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Health records ─────────────────────────────────────────────────
    // Per-homePerson medical history: providers, visits, and lab results.
    // Generic on purpose — a pregnancy (below) layers a care timeline on
    // top, but the same tables serve anyone in the household, including
    // a baby once they're a homePerson. Calendar events stay the source
    // of truth for *when* an appointment is; a visit row is the clinical
    // record of what happened (and the questions to ask beforehand).
    // Scanned reports / portal PDFs live in homeDocument (type MEDICAL,
    // Duo-gated) and are linked by documentId rather than stored here.
    homeHealthProvider: a
      .model({
        name: a.string().required(), // "Dr. Smith" or "Austin Regional Clinic Lab"
        // Free text: "OB/GYN", "Lab", "Hospital", "Pediatrician", "Dentist"…
        specialty: a.string(),
        practice: a.string(),
        // Legacy single number — superseded by `phones`; still shown
        // until it's edited (the UI folds it into phones on save).
        phone: a.string(),
        phones: a.ref("HealthProviderPhone").array(),
        address: a.string(),
        portalUrl: a.url(),
        // Whose provider this is. Empty = household-wide (e.g. a lab).
        personIds: a.id().array(),
        notes: a.string(),
        active: a.boolean().default(true),
      })
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    HealthProviderPhone: a.customType({
      kind: a.enum(["CLINIC", "PERSONAL", "AFTER_HOURS", "NURSE_LINE", "SCHEDULING", "BILLING", "FAX", "OTHER"]),
      number: a.string().required(),
      label: a.string(), // free text, e.g. "Dr. Lee's cell", "L&D triage"
    }),

    homeMedicalVisit: a
      .model({
        personId: a.id().required(),
        providerId: a.id(),
        // Linked calendar event. Every non-cancelled visit gets one,
        // created/updated by syncVisitEvent (lib/health.ts) on save.
        eventId: a.id(),
        // Set when the visit belongs to a pregnancy — lets the /health
        // page show gestational age at the time of the visit.
        pregnancyId: a.id(),
        // Care-timeline item this visit fulfils (e.g. anatomy scan).
        careItemId: a.id(),
        visitAt: a.datetime().required(),
        kind: a.enum([
          "PRENATAL",
          "ULTRASOUND",
          "LAB_DRAW",
          "CHECKUP",
          "SPECIALIST",
          "VACCINE",
          "URGENT",
          "OTHER",
        ]),
        // PLANNED visits collect questions ahead of time; flipped to
        // COMPLETED once notes / vitals are logged.
        status: a.enum(["PLANNED", "COMPLETED", "CANCELLED"]),
        title: a.string(),
        // Markdown list of questions to ask at this visit. Agent appends
        // to the next PLANNED visit via add_visit_question.
        questions: a.string(),
        notes: a.string(),
        followUp: a.string(),
        // Vitals as taken at the visit. Stored as numbers so they chart.
        weightLb: a.float(),
        bpSystolic: a.integer(),
        bpDiastolic: a.integer(),
        fetalHeartRate: a.integer(), // bpm
        documentIds: a.id().array(),
        createdBy: a.string(),
      })
      .secondaryIndexes((index) => [index("personId"), index("pregnancyId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // One row per measured analyte (not per panel) so values trend over
    // time and "what's her blood type?" is a single lookup. A panel
    // ("First-trimester labs") is just the shared `panel` label on the
    // rows that came back together.
    homeLabResult: a
      .model({
        personId: a.id().required(),
        visitId: a.id(),
        careItemId: a.id(),
        panel: a.string(),
        testName: a.string().required(), // "Hemoglobin", "Blood type", "GBS"
        // valueText is always set (as printed on the report: "O+",
        // "Negative", "11.8"); valueNum is set when numeric so it charts.
        valueText: a.string(),
        valueNum: a.float(),
        unit: a.string(),
        referenceRange: a.string(),
        flag: a.enum([
          "NORMAL",
          "LOW",
          "HIGH",
          "ABNORMAL",
          "POSITIVE",
          "NEGATIVE",
          "PENDING",
        ]),
        collectedAt: a.date(),
        resultedAt: a.date(),
        lab: a.string(),
        documentId: a.id(),
        notes: a.string(),
        createdBy: a.string(),
      })
      .secondaryIndexes((index) => [index("personId"), index("visitId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Pregnancy ──────────────────────────────────────────────────────
    // Anchor for gestational age everywhere (home page, daily summary,
    // agent context). dueDate is the source of truth — lmpDate is kept
    // for reference, but a dating ultrasound can move dueDate and every
    // care-item window follows (see lib/pregnancy.ts).
    homePregnancy: a
      .model({
        personId: a.id().required(),
        lmpDate: a.date(),
        dueDate: a.date().required(),
        dueDateSource: a.enum(["LMP", "ULTRASOUND", "IVF", "OTHER"]),
        providerId: a.id(),
        hospitalName: a.string(),
        status: a.enum(["ACTIVE", "DELIVERED", "ENDED"]),
        deliveredAt: a.date(),
        notes: a.string(),
      })
      .secondaryIndexes((index) => [index("personId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // One row per prenatal care milestone, seeded from the template in
    // lib/pregnancy.ts when the pregnancy is created. `key` ties the row
    // back to its template entry so windows can be recomputed when the
    // due date changes; hand-added items have a null key and keep their
    // windows as entered.
    homeCareItem: a
      .model({
        pregnancyId: a.id().required(),
        key: a.string(),
        title: a.string().required(),
        category: a.enum([
          "VISIT",
          "LAB",
          "IMAGING",
          "SCREENING",
          "VACCINE",
          "TREATMENT",
          "ADMIN",
        ]),
        optional: a.boolean().default(false),
        windowStart: a.date().required(),
        windowEnd: a.date().required(),
        status: a.enum(["UPCOMING", "SCHEDULED", "DONE", "SKIPPED", "NOT_APPLICABLE"]),
        eventId: a.id(),
        visitId: a.id(),
        // When it's booked (status SCHEDULED). Real UTC, like calendar
        // events. Kept in step with the linked visit's visitAt.
        scheduledAt: a.datetime(),
        completedAt: a.date(), // when it was done (status DONE)
        notes: a.string(),
        sortOrder: a.integer().default(0),
      })
      .secondaryIndexes((index) => [index("pregnancyId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── House map ──────────────────────────────────────────────────────
    // Floors and rooms of the house, drawn to scale. Geometry is data
    // (points in FEET from the floor's top-left corner), and the SVG is
    // generated from it (lib/floorplan.ts) — so it stays measurement-
    // accurate, clickable, and exportable. Closets and storage spaces
    // are rooms of kind CLOSET/STORAGE with parentRoomId pointing at the
    // room they open off. Inventory items link here via roomId.
    RoomPoint: a.customType({
      x: a.float().required(), // feet, left → right
      y: a.float().required(), // feet, top → bottom
    }),

    homeFloor: a
      .model({
        name: a.string().required(), // "First floor", "Second floor"
        level: a.integer().required(), // 1, 2… (0 = basement)
        notes: a.string(),
      })
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    homeRoom: a
      .model({
        floorId: a.id().required(),
        name: a.string().required(),
        kind: a.enum([
          "ROOM",
          "BEDROOM",
          "BATHROOM",
          "KITCHEN",
          "LIVING",
          "DINING",
          "OFFICE",
          "LAUNDRY",
          "HALLWAY",
          "STAIRS",
          "CLOSET",
          "STORAGE",
          "GARAGE",
          // Unusable space inside the walls (duct / plumbing chases, attic
          // bulkheads): drawn hatched, no label.
          "CHASE",
          // Site plan ("Lot" level): boundary, house footprint, lawn,
          // and paved areas (drive, walks, patio, A/C pad).
          "LOT",
          "FOOTPRINT",
          "YARD",
          "HARDSCAPE",
          "OTHER",
        ]),
        // Closet → the bedroom it belongs to, etc.
        parentRoomId: a.id(),
        // Outline, clockwise, in feet. A rectangle is 4 points.
        points: a.ref("RoomPoint").array().required(),
        // Optional label anchor (feet); defaults to the outline's center.
        labelX: a.float(),
        labelY: a.float(),
        // Home Assistant area name, so devices can be placed on the map.
        haArea: a.string(),
        notes: a.string(),
        sortOrder: a.integer().default(0),
      })
      .secondaryIndexes((index) => [index("floorId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Inventory ───────────────────────────────────────────────────────
    // Modular: one base row per item (what it is, whose it is, whether we
    // own it or want it, what it cost) plus an optional detail row for
    // categories that need their own fields — homeInventoryClothing and
    // homeInventoryConsumable, picked by the category's detailType. Other
    // categories are base-only. A new kind of detail fields gets its own
    // homeInventory<Category> model keyed by itemId (same pattern as
    // gennaroanesi.com's inventoryItem + inventoryFirearm, …).
    //
    // status WISHLIST doubles as the (private) baby registry. Items for
    // the baby on the way carry pregnancyId until the baby is a
    // homePerson; after that, ownerPersonId points at them.
    // Editable tree of categories (parentId null = top level). detailType
    // is inherited by subcategories; see categoryTree in lib/inventory.ts.
    homeInventoryCategory: a
      .model({
        name: a.string().required(),
        parentId: a.id(), // FK → homeInventoryCategory.id
        detailType: a.enum(["CLOTHING", "CONSUMABLE", "FIREARM", "AMMO", "FILAMENT", "INSTRUMENT", "PHOTOGRAPHY", "ELECTRONIC"]), // lib/inventory-details.ts
        sortOrder: a.integer().default(0),
      })
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    homeInventoryItem: a
      .model({
        ...inventoryItemFields,
        // Replaced by categoryId and no longer read or written. Stays until
        // scripts/inventory-categories-backfill.ts has run in prod.
        category: a.enum([
          "CLOTHING",
          "CONSUMABLE", // diapers, wipes, formula, pantry, toiletries
          "GEAR", // stroller, car seat, carrier, luggage
          "FURNITURE",
          "KITCHEN",
          "ELECTRONICS",
          "TOYS",
          "BOOKS",
          "TOOLS",
          "OTHER",
        ]),
      })
      .secondaryIndexes((index) => [index("ownerPersonId"), index("pregnancyId"), index("petId"), index("roomId"), index("parentItemId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    homeInventoryClothing: a
      .model({
        itemId: a.id().required(), // FK → homeInventoryItem.id (1:1)
        // Free text with presets in lib/inventory.ts: "NB", "0-3M", "3T", "M".
        size: a.string(),
        color: a.string(),
        // "Onesie", "Sleeper", "Pants", "Jacket"…
        type: a.string(),
        season: a.enum(["ALL", "WARM", "COLD"]),
      })
      .secondaryIndexes((index) => [index("itemId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    homeInventoryConsumable: a
      .model({
        itemId: a.id().required(), // FK → homeInventoryItem.id (1:1)
        unit: a.string(), // "pack", "box", "can", "diapers"
        // At or below this quantity the item is low and gets added to
        // the shopping list (shoppingListId, else the default list).
        lowStockThreshold: a.integer(),
        shoppingListId: a.id(),
        expiresOn: a.date(),
      })
      .secondaryIndexes((index) => [index("itemId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Specialized inventory (docs/inventory-specialized.md) ──────────
    // Detail models for the types moved from gennaroanesi.com, one per
    // detailType, 1:1 with an item by itemId; fields mirror
    // lib/inventory-details.ts. Choice fields are strings validated by the
    // ops against the spec, so adding an option needs no schema change.
    homeInventoryFilament: a
      .model({
        itemId: a.id().required(), // FK → homeInventoryItem.id (1:1)
        material: a.string(), // PLA, PETG, PLA_CF…
        variant: a.string(), // Matte, Silk, HF…
        color: a.string(),
        weightG: a.integer(), // per spool; spools = the item's quantity
        diameter: a.string(), // "1.75" | "2.85"
      })
      .secondaryIndexes((index) => [index("itemId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    homeInventoryInstrument: a
      .model({
        itemId: a.id().required(),
        type: a.string(), // GUITAR, BASS, AMPLIFIER, PEDAL, KEYBOARD, OTHER
        serialNumber: a.string(),
        color: a.string(),
        strings: a.integer(),
        tuning: a.string(),
        bodyMaterial: a.string(),
        finish: a.string(),
      })
      .secondaryIndexes((index) => [index("itemId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    homeInventoryPhotography: a
      .model({
        itemId: a.id().required(),
        type: a.string(), // CAMERA, LENS, DRONE, GIMBAL, TRIPOD, LIGHT, ACCESSORY, OTHER
        serialNumber: a.string(),
        mount: a.string(),
        sensorFormat: a.string(),
        focalLengthMin: a.float(), // mm
        focalLengthMax: a.float(), // mm; = min for a prime
        apertureMax: a.float(), // f-stop
        stabilized: a.boolean(),
        weightG: a.integer(),
        maxFlightTimeMin: a.integer(), // drones
        subC250g: a.boolean(), // drones: under the FAA registration threshold
      })
      .secondaryIndexes((index) => [index("itemId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    homeInventoryElectronic: a
      .model({
        itemId: a.id().required(),
        type: a.string(), // RESISTOR, CAPACITOR, IC, MODULE, TOOL…; count = the item's quantity
        partNumber: a.string(),
        valueText: a.string(), // "10kΩ", "100µF 25V"
        packaging: a.string(), // THT, SMD-0805, DIP-8…
        voltageRating: a.float(),
        currentRatingA: a.float(),
        powerRatingW: a.float(),
        tolerancePct: a.float(),
        color: a.string(),
      })
      .secondaryIndexes((index) => [index("itemId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // Owner-only (ownerOnly above): items of private detail types (firearms,
    // ammo) and everything about them. Other household logins can't read
    // them at all; the ops / agent Lambdas reach them through the
    // schema-level allow.resource grants and only hand them to their owner.
    // Deliberately no allow.authenticated("identityPool"): any signed-in
    // user could use that.
    homePrivateInventoryItem: a
      .model({
        ...inventoryItemFields,
        ownerUsername: a.string(), // Cognito username = homePerson.cognitoUsername
      })
      .secondaryIndexes((index) => [index("ownerPersonId"), index("roomId"), index("parentItemId")])
      .authorization(ownerOnly),

    homeInventoryFirearm: a
      .model({
        itemId: a.id().required(), // FK → homePrivateInventoryItem.id (1:1)
        type: a.string(), // HANDGUN, RIFLE, SHOTGUN, SBR, SUPPRESSOR, OTHER
        caliber: a.string(),
        serialNumber: a.string(),
        action: a.string(),
        barrelLength: a.string(),
        finish: a.string(),
        ownerUsername: a.string(),
      })
      .secondaryIndexes((index) => [index("itemId")])
      .authorization(ownerOnly),

    // One item per purchase (lot): quantity = units bought (unit), the lot's
    // rounds on hand drop as use is logged, oldest lots first.
    homeInventoryAmmo: a
      .model({
        itemId: a.id().required(), // FK → homePrivateInventoryItem.id (1:1)
        caliber: a.string().required(), // totals and minimums go by caliber
        unit: a.string(), // ROUNDS | BOX | CASE
        roundsPerUnit: a.integer(),
        roundsAvailable: a.integer(),
        grain: a.integer(),
        bulletType: a.string(),
        velocityFps: a.integer(),
        ownerUsername: a.string(),
      })
      .secondaryIndexes((index) => [index("itemId")])
      .authorization(ownerOnly),

    // A logged use ("200 rounds of 9mm at the range"): the lots it drew from,
    // so it can be undone.
    homeAmmoUse: a
      .model({
        caliber: a.string().required(),
        rounds: a.integer().required(),
        date: a.date().required(),
        note: a.string(),
        lots: a.json(), // [{ itemId, rounds }]
        personId: a.id(), // who logged it
        ownerUsername: a.string(),
      })
      .authorization(ownerOnly),

    // Minimum rounds on hand per caliber; below it the owner gets a DM
    // (once per crossing: notifiedAt is cleared when it's back above).
    homeAmmoThreshold: a
      .model({
        caliber: a.string().required(),
        minRounds: a.integer().required(),
        enabled: a.boolean().default(true),
        notifiedAt: a.datetime(),
        ownerUsername: a.string(),
      })
      .authorization(ownerOnly),

    // ── Wardrobe ────────────────────────────────────────────────────────
    // Per-person closets, separate from household inventory: clothing
    // here carries styling data (swatch, fabric, fit, formality) that the
    // outfit suggester reasons over. Categories are free strings so each
    // person gets their own set (Golf for one, Blouses for the other);
    // the ordered list lives on homeWardrobeProfile. See lib/wardrobe.ts.
    homeWardrobeProfile: a
      .model({
        personId: a.id().required(), // FK → homePerson.id (1:1)
        // Ordered category list for this person's closet tabs.
        categories: a.string().array(),
        // Free-text style brief the suggester follows: palettes, rules,
        // what to avoid ("old-money British; no black on top").
        styleNotes: a.string(),
        referenceImageKeys: a.string().array(), // First photo is the primary reference.
        fitNotes: a.string(),
        // { "Pants": "34", "Tops": "XL" } — reference only.
        sizes: a.json(),
      })
      .secondaryIndexes((index) => [index("personId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    homeWardrobeItem: a
      .model({
        ownerPersonId: a.id().required(), // FK → homePerson.id
        category: a.string().required(), // one of the owner's profile categories
        name: a.string().required(),
        brand: a.string(),
        color: a.string(),
        colorHex: a.string(), // "#1f2a44" — swatch + suggester palette
        size: a.string(),
        fabric: a.string(),
        fit: a.string(),
        styleCode: a.string(),
        status: a.enum(["KEEP", "TAILOR", "RETIRE", "NEW", "WISHLIST"]),
        season: a.enum(["ALL", "WARM", "COLD"]),
        formality: a.enum(["ATHLETIC", "CASUAL", "SMART_CASUAL", "OFFICE", "DRESSY"]),
        notes: a.string(),
        url: a.url(),
        price: a.float(), // USD; paid for owned, expected for wishlist
        quantity: a.integer(), // identical copies owned; null means 1
        // S3 keys under home/wardrobe/; the first one is the main photo.
        imageKeys: a.string().array(),
        lastWornOn: a.date(),
        // Stable id from an import (e.g. the old closet artifact) so a
        // re-run updates instead of duplicating.
        externalId: a.string(),
      })
      // ownerPersonId + category: the closet page loads each category's
      // first page in parallel (lib/wardrobe-data.ts).
      .secondaryIndexes((index) => [index("ownerPersonId"), index("ownerPersonId").sortKeys(["category"]).name("byOwnerCategory")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // A saved outfit: hand-built, accepted from the suggester, or imported.
    homeWardrobeLook: a
      .model({
        ownerPersonId: a.id().required(),
        title: a.string().required(),
        palette: a.string(), // "Navy + grey"
        occasion: a.string(), // "Office", "Weekend", "Golf"
        note: a.string(), // why it works
        previewImageKey: a.string(),
        tryOnJobId: a.id(),
        stylingInstructions: a.string(),
        generationBrief: a.string(),
        itemIds: a.id().array(), // FK array → homeWardrobeItem.id
        source: a.enum(["MANUAL", "SUGGESTED", "IMPORTED"]),
        sortOrder: a.float(),
        externalId: a.string(),
      })
      .secondaryIndexes((index) => [index("ownerPersonId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // Durable render cache; only the renderer can write outputs/status.
    homeWardrobeTryOn: a
      .model({
        ownerPersonId: a.id().required(),
        itemIds: a.id().array(),
        referenceImageKeys: a.string().array(),
        stylingInstructions: a.string(),
        renderInputs: a.json(),
        model: a.string().required(),
        status: a.enum(["QUEUED", "PROCESSING", "READY", "FAILED"]),
        previewImageKey: a.string(),
        error: a.string(),
        attempt: a.string().required(),
      })
      .secondaryIndexes((index) => [index("ownerPersonId")])
      .authorization((allow) => [
        allow.group("home-users").to(["read"]),
        allow.authenticated("identityPool").to(["read"]),
      ]),

    // "Wore this today" log — keeps the suggester from repeating itself.
    homeWardrobeWear: a
      .model({
        personId: a.id().required(),
        date: a.date().required(),
        itemIds: a.id().array(),
        lookId: a.id(),
        note: a.string(),
      })
      .secondaryIndexes((index) => [index("personId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // Trip looks: one saved packing plan per (trip, person). The
    // planTripOutfits mutation writes it (status GENERATING → READY or
    // FAILED) so a slow Claude call still lands after AppSync's 30s limit;
    // the page polls the record. Logic lives in lib/wardrobe-trip.ts.
    homeWardrobeTripPlan: a
      .model({
        tripId: a.id().required(), // FK → homeTrip.id
        personId: a.id().required(), // FK → homePerson.id
        capacity: a.enum(["CARRY_ON", "CHECKED", "PIECES"]),
        maxPieces: a.integer(), // only for PIECES
        activities: a.json(), // [{ date?: "YYYY-MM-DD", text }]
        request: a.string(),
        status: a.enum(["GENERATING", "READY", "FAILED"]),
        error: a.string(),
        context: a.string(), // "Lisbon; 58–74°F"
        weather: a.json(), // TripDayWeather[]
        looks: a.json(), // TripLook[]
        packItemIds: a.id().array(),
        packedItemIds: a.id().array(), // ticked off while packing
        tips: a.string(),
        generatedAt: a.datetime(),
        // Tweaks asked for so far ("pack something more low-profile than
        // the field jacket"); re-planning from scratch still follows them.
        feedback: a.string().array(),
        // The plan before the last tweak or re-plan (TripPlanSnapshot), for undo.
        previousPlan: a.json(),
        // SUGGEST: Claude picks what to pack. PICKED: the person picked
        // (pickedItemIds, pickedCopies {itemId: n} when more than 1) and
        // Claude builds looks from those and reviews them (review, a
        // TripReview). perDay false = mix-and-match looks, not one per day.
        mode: a.enum(["SUGGEST", "PICKED"]),
        pickedItemIds: a.id().array(),
        pickedCopies: a.json(),
        perDay: a.boolean(),
        review: a.json(),
      })
      .secondaryIndexes((index) => [index("tripId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Trip ────────────────────────────────────────────────────────────
    // Multi-day trip; days and events reference trips via tripId.
    homeTrip: a
      .model({
        name: a.string().required(),
        type: a.enum(["LEISURE", "WORK", "FLYING", "FAMILY"]),
        startDate: a.date().required(),
        endDate: a.date().required(),
        destination: locationCustomType,
        notes: a.string(),
        participantIds: a.id().array(), // FK array → homePerson.id
        // Vault documents (homeDocument) and artifacts (homeNote) linked to
        // the trip, beyond the notes whose parent it is: set_trip_links
        // (lib/ops/trip-links.ts); the delete ops drop removed ids.
        documentIds: a.id().array(),
        noteIds: a.id().array(),
        legs: a.hasMany("homeTripLeg", "tripId"),
        reservations: a.hasMany("homeTripReservation", "tripId"),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // ── Trip Leg ────────────────────────────────────────────────────────
    // One transportation segment of a trip (outbound flight, return drive,
    // multi-city flight, etc). A trip can have many legs.
    homeTripLeg: a
      .model({
        tripId: a.id().required(),
        trip: a.belongsTo("homeTrip", "tripId"),
        mode: a.enum([
          "COMMERCIAL_FLIGHT",
          "PERSONAL_FLIGHT",
          "CAR",
          "TRAIN",
          "BUS",
          "BOAT",
          "OTHER",
        ]),
        departAt: a.datetime(),
        arriveAt: a.datetime(),
        fromLocation: locationCustomType,
        toLocation: locationCustomType,
        confirmationCode: a.string(),
        url: a.url(),
        notes: a.string(),
        // Commercial flight fields
        airline: a.string(),
        flightNumber: a.string(),
        // Personal flight field
        aircraft: a.string(), // tail number, e.g. N12345
        sortOrder: a.integer().default(0),
      })
      .secondaryIndexes((index) => [index("tripId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Trip Reservation ────────────────────────────────────────────────
    // Non-transportation bookings for a trip: hotels, car rentals,
    // tickets, tours, etc. Separate from homeTripLeg because legs are
    // strictly about getting from A to B.
    //
    // TIME CONVENTION: startAt/endAt follow the SAME local-wall-clock
    // rule as homeTripLeg.departAt/arriveAt — an ISO 8601 string with a
    // "Z" suffix that is a syntactic placeholder only (NOT UTC). A 3:00
    // PM check-in in Rome is stored as "2026-07-02T15:00:00.000Z"
    // regardless of where the entry is made from. Use the helpers in
    // lib/trip.ts (parseLegIso / formatLegTime / legIsoToLocalDate) to
    // display these values — never run them through new Date().
    homeTripReservation: a
      .model({
        tripId: a.id().required(),
        trip: a.belongsTo("homeTrip", "tripId"),
        type: a.enum([
          "HOTEL",
          "CAR_RENTAL",
          "TICKET",
          "TOUR",
          "RESTAURANT",
          "ACTIVITY",
          "OTHER",
        ]),
        name: a.string().required(),
        startAt: a.datetime(),
        endAt: a.datetime(),
        location: locationCustomType,
        confirmationCode: a.string(),
        url: a.url(),
        cost: a.float(),
        currency: a.string(),
        notes: a.string(),
        sortOrder: a.integer().default(0),
      })
      .secondaryIndexes((index) => [index("tripId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Calendar Day ────────────────────────────────────────────────────
    // One record per (date, person). Tracks status, location, PTO, trip link.
    homeCalendarDay: a
      .model({
        date: a.date().required(),
        personId: a.id().required(),
        status: a.enum([
          "WORKING_HOME",
          "WORKING_OFFICE",
          "TRAVEL",
          "VACATION",
          "WEEKEND_HOLIDAY",
          "PTO",
          "CHOICE_DAY",
          // Care, for someone with the CARE feature (a baby / kid):
          // lib/person-features.ts CARE_STATUSES.
          "DAYCARE",
          "NANNY",
          "WITH_US",
          "FAMILY_CARE",
        ]),
        timezone: a.string(),
        location: locationCustomType,
        notes: a.string(),
        ptoFraction: a.float().default(0),
        tripId: a.id(),
      })
      .secondaryIndexes((index) => [index("date"), index("personId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Pet Day ─────────────────────────────────────────────────────────
    // Where a pet is on a day (Dolce at daycare / boarding / with a
    // sitter), marked by hand in the week planner. One row per
    // (date, petId); no row = nothing planned.
    homePetDay: a
      .model({
        date: a.date().required(),
        petId: a.id().required(),
        status: a.enum(["DAYCARE", "BOARDING", "SITTER", "WITH_US"]),
        notes: a.string(),
      })
      .secondaryIndexes((index) => [index("date")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Week Review ─────────────────────────────────────────────────────
    // The Sunday review of a week (lib/week-plan.ts): when it was done,
    // by whom, and notes. `summary` holds the AI-written summary (later).
    homeWeekReview: a
      .model({
        weekStart: a.date().required(), // the Monday
        reviewedAt: a.datetime(),
        reviewedBy: a.string(),
        notes: a.string(),
        summary: a.string(),
      })
      .identifier(["weekStart"])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Task ────────────────────────────────────────────────────────────
    homeTask: a
      .model({
        title: a.string().required(),
        description: a.string(),
        assignedPersonIds: a.id().array(), // empty = household
        // For one-time tasks (`recurrence == null`) this is the single
        // due moment and `isCompleted` / `completedAt` close the row.
        // For recurring tasks (`recurrence != null`) this mirrors the
        // currently-open occurrence's `scheduledFor` so legacy callers
        // (the agent's task tools, older clients) keep reading sane
        // values; the source of truth is `homeTaskOccurrence`.
        dueDate: a.datetime(),
        isCompleted: a.boolean().default(false),
        recurrence: a.string(),
        completedAt: a.datetime(),
        createdBy: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // ── Task occurrence (recurring tasks only) ─────────────────────────
    // One row per cycle of a recurring homeTask. Generated by the
    // taskOccurrenceAction Lambda when a previous occurrence is closed,
    // or lazily for legacy recurring tasks the first time a client
    // takes an action on them. Closed = completedAt OR skippedAt set;
    // exactly one row per series should be open at a time.
    homeTaskOccurrence: a
      .model({
        taskId: a.id().required(),
        scheduledFor: a.datetime().required(),
        completedAt: a.datetime(),
        completedByPersonId: a.id(),
        skippedAt: a.datetime(),
        skipReason: a.string(),
      })
      .secondaryIndexes((idx) => [idx("taskId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Finance ─────────────────────────────────────────────────────────
    // Household finances: the joint account(s), their transactions (synced
    // from SimpleFIN by the finance-sync Lambda), scheduled transactions,
    // a versioned budget, savings goals and spend groups, plus positions in
    // invested accounts. Ported and trimmed from gennaroanesi.com's finance
    // module (no lots, quotes or RSU). See docs/finance-handoff.md. Pure logic lives in
    // lib/finance/ and is shared by the pages, the ops and the Lambda.

    homeFinanceAccount: a
      .model({
        name: a.string().required(),
        // BROKERAGE / RETIREMENT are invested accounts (401k, IRA, Schwab):
        // the sync pulls their balance and positions (homeFinanceHolding),
        // never their transactions, which aren't household cash flow.
        type: a.enum(["CHECKING", "SAVINGS", "BROKERAGE", "RETIREMENT", "CREDIT", "LOAN", "CASH", "OTHER"]),
        retirementType: a.enum(["_401K", "TRAD_IRA", "ROTH_IRA", "HSA", "SEP_IRA", "OTHER"]), // RETIREMENT only
        institution: a.string(),
        last4: a.string(),
        // Signed: positive = asset, negative = owed (cards, loans). For an
        // invested account, the total value (cash + positions), unlike
        // gennaroanesi.com, which stores cash only there.
        currentBalance: a.float().required().default(0),
        currency: a.string().default("USD"),
        // Empty = joint/household. Set for a member's own account tracked
        // here (e.g. a personal card that pays household bills).
        ownerPersonIds: a.id().array(),
        active: a.boolean().default(true),
        sortOrder: a.integer(),
        // Cash buffer for CHECKING: the overview warns when the projected
        // balance (after scheduled debits) dips below it.
        minBalance: a.float(),
        creditLimit: a.float(), // CREDIT only
        statementDueDay: a.integer(), // CREDIT only: day of month
        apr: a.float(), // CREDIT/LOAN, decimal (0.0625)
        apy: a.float(), // SAVINGS, decimal
        // SimpleFIN Bridge account id ("ACT-…"). When set, finance-sync
        // pulls this account's balance and transactions. Each token also
        // sees personal accounts, so only mapped ids are requested.
        simplefinAccountId: a.string(),
        // Which SimpleFIN connection (whose subscription) the id belongs
        // to: a key from lib/finance/simplefin-connections.ts. Null = the
        // first one (rows from before there were two).
        simplefinConnection: a.string(),
        balanceUpdatedAt: a.datetime(),
        lastSyncAt: a.datetime(),
        lastSyncDetails: a.string(), // JSON summary of the last run for this account
        notes: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    homeFinanceTransaction: a
      .model({
        accountId: a.id().required(),
        amount: a.float().required(), // positive = in, negative = out
        type: a.enum(["INCOME", "EXPENSE", "TRANSFER"]),
        category: a.string(),
        // Who set the category: RULE (rule table, recomputable), LLM
        // (classifier fallback, recomputable) or MANUAL (never touched by
        // automation).
        categorySource: a.enum(["RULE", "LLM", "MANUAL"]),
        description: a.string(),
        date: a.date().required(),
        status: a.enum(["POSTED", "PENDING"]),
        // Household member this money is attributed to: the contributor
        // for money in (Contribution), the spender for money out when a
        // rule or a person can tell (card last-4). Null = household.
        personId: a.id(),
        personSource: a.enum(["RULE", "MANUAL"]),
        goalId: a.id(),
        spendGroupId: a.id(),
        // Copy of the spend group's keepOutOfBudget (set by the finance ops
        // whenever spendGroupId or the switch changes): true = not counted
        // in the monthly budget. Tagged rows count there by default.
        outOfBudget: a.boolean(),
        toAccountId: a.id(), // TRANSFER destination
        recurringId: a.id(), // scheduled transaction this realizes
        importHash: a.string(), // dedup fingerprint (date|amount|description)
        // Itemization for a charge spanning categories (an Amazon order):
        // JSON [{ name, amount, category, quantity? }]. When set, category
        // totals split the charge across the items' categories, scaled to
        // the charge (lib/finance/categories.ts categoryParts).
        lineItems: a.string(),
        // Whose budget: "household" or a person id; null = the account's
        // (joint → household, one owner → that person). lib/finance/ledger.ts.
        ledger: a.string(),
        // Who set `ledger`: MANUAL (never overridden), SCHEDULE (its bill),
        // RULE (a category rule; a bill's ledger replaces it). Null on rows
        // from before this: treated as a choice unless it's the account's.
        ledgerSource: a.string(),
        sfTransactionId: a.string(), // SimpleFIN id: stable across pending → posted
        notes: a.string(),
      })
      .secondaryIndexes((index) => [
        index("accountId").sortKeys(["date"]),
        index("recurringId"),
        index("spendGroupId"),
      ])
      .authorization((allow) => [allow.group("home-users")]),

    // Scheduled transaction: mortgage, car, utilities, each member's
    // contribution. Replaces homeBill. Drives the projected balance and
    // the budget's "committed" figure; the matcher links posted rows to it.
    homeFinanceRecurring: a
      .model({
        accountId: a.id().required(),
        amount: a.float().required(), // positive = in, negative = out
        type: a.enum(["INCOME", "EXPENSE", "TRANSFER"]),
        toAccountId: a.id(),
        category: a.string(),
        description: a.string().required(),
        cadence: a.enum(["ONCE", "WEEKLY", "BIWEEKLY", "MONTHLY", "QUARTERLY", "SEMIANNUALLY", "ANNUALLY"]),
        startDate: a.date().required(),
        endDate: a.date(), // inclusive; null = no end
        nextDate: a.date(),
        // Monthly-ish cadences: due on the last day of each month instead
        // of startDate's day (lib/finance/dates.ts monthlyAnchor).
        lastDayOfMonth: a.boolean(),
        active: a.boolean().default(true),
        autopay: a.boolean().default(false), // false (the default for new ones) = someone pays it by hand
        personId: a.id(), // contributor for INCOME rules
        goalId: a.id(),
        spendGroupId: a.id(),
        // Substring or /regex/flags matched against bank descriptions to
        // link posted transactions ("ROCKET MORTGAGE", "/TOYOTA.*PMT/i").
        matchPattern: a.string(),
        // Whose budget it counts in when not its account's: "household" or
        // a person id (lib/finance/ledger.ts scheduleLedger). A household
        // bill paid from a personal card. Linked transactions get it too.
        ledger: a.string(),
        url: a.url(),
        notes: a.string(),
      })
      .secondaryIndexes((index) => [index("accountId")])
      .authorization((allow) => [allow.group("home-users")]),

    // Versioned budget bucket (SCD type 2): a change closes the current
    // row (effectiveTo) and inserts a new one with the same seriesId, so
    // past periods are judged against the budget that governed them.
    // INCOME lines declare what each member contributes (personId);
    // EXPENSE lines cover a set of categories. A category belongs to at
    // most one in-force EXPENSE bucket (lib/finance/budget.ts validates).
    homeFinanceBudget: a
      .model({
        seriesId: a.id().required(),
        name: a.string().required(),
        kind: a.enum(["INCOME", "SAVINGS", "EXPENSE"]),
        personId: a.id(), // INCOME: the contributor
        accountId: a.id(), // SAVINGS: the account the money goes into
        categories: a.string().array(),
        amount: a.float().required(), // positive magnitude per period
        period: a.enum(["MONTHLY", "QUARTERLY", "SEMIANNUALLY", "ANNUALLY", "ONCE"]),
        rollover: a.boolean().default(false),
        effectiveFrom: a.date().required(),
        effectiveTo: a.date(), // null = open-ended
        active: a.boolean().default(true),
        label: a.string(), // names the change: "baby arrives"
        ledger: a.string(), // whose budget: "household" (or null) or a person id (lib/finance/ledger.ts)
        notes: a.string(),
        // Household EXPENSE line: the income category that pays for it ("Income: RSUs"); spending on
        // it paid from a person's own account counts as that person's money of that kind. null = their default.
        fundedBy: a.string(),
        // SAVINGS: every account it measures (balance change over the period,
        // brokerage / retirement included). accountId = the first, for older apps.
        accountIds: a.string().array(),
        // Household INCOME line with categories: also the person's default (takes their untagged money).
        fundingDefault: a.boolean(),
      })
      .secondaryIndexes((index) => [index("seriesId")])
      .authorization((allow) => [allow.group("home-users")]),

    homeFinanceSavingsGoal: a
      .model({
        name: a.string().required(),
        targetAmount: a.float().required(),
        // Manual progress. Ignored when the goal has funding accounts:
        // progress is then their balances, allocated across the goals
        // drawing on them in priority order (lower first), each capped at
        // its target (lib/finance/goals.ts).
        currentAmount: a.float().default(0),
        fundingAccountId: a.id(), // single account (older goals)
        fundingAccountIds: a.id().array(), // several (both 401ks for retirement)
        priority: a.integer().default(100),
        targetDate: a.date(),
        active: a.boolean().default(true),
        notes: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // Checkpoint on the way to a goal ("$50k by Dec 2027"), ported from
    // gennaroanesi.com's financeGoalMilestone. Status is derived against the
    // goal's current progress (lib/finance/goals.ts milestoneViews): HIT
    // when progress reaches targetAmount, MISSED once targetDate passes
    // without it, else PENDING. Written through save_finance_goal.
    homeFinanceGoalMilestone: a
      .model({
        goalId: a.id().required(),
        targetAmount: a.float().required(),
        targetDate: a.date().required(),
        label: a.string(),
        notes: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // Cuts across categories: a trip, the nursery, a remodel. Tagged
    // transactions count here instead of against the monthly budget.
    homeFinanceSpendGroup: a
      .model({
        name: a.string().required(),
        kind: a.enum(["TRIP", "PROJECT", "EVENT", "OTHER"]),
        budget: a.float(),
        startDate: a.date(),
        endDate: a.date(),
        tripId: a.id(), // optional link to homeTrip
        notes: a.string(),
        // Its transactions count in the monthly budget under their
        // category unless this is on (a remodel paid from savings).
        // Copied onto each tagged row as outOfBudget.
        keepOutOfBudget: a.boolean(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // The finance category tree (the Categories window, like inventory's).
    // Rows elsewhere keep the category as its path text, "Parent: Child"
    // (transactions, line items, rules, budget lines, schedules, invoices),
    // so renaming or moving one rewrites them (save_finance_category,
    // lib/finance/category-tree.ts). Names can't contain ":".
    homeFinanceCategory: a
      .model({
        name: a.string().required(),
        parentId: a.id(), // FK → homeFinanceCategory.id; null = top level
        sortOrder: a.integer().default(0),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // Editable classification rules, first match wins by sortOrder.
    // pattern = "/regex/flags" or a case-insensitive substring. personId
    // also attributes the row (e.g. "transfer from … 1234" → Gennaro).
    // Empty table = the bundled lib/finance/category-rules.json.
    homeFinanceCategoryRule: a
      .model({
        pattern: a.string().required(),
        category: a.string(),
        personId: a.id(),
        // Whose budget matching transactions count in ("household" or a
        // person id); null = their account's. Never overrides a budget set
        // by hand or by the transaction's bill (lib/finance/ledger.ts).
        ledger: a.string(),
        // Only transactions in these accounts; empty = every account. A rule
        // for an account is tried before the rules for every account.
        accountIds: a.string().array(),
        sortOrder: a.integer().required(),
        active: a.boolean().default(true),
        notes: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // One row per finance-sync run: the audit trail of what SimpleFIN
    // returned and what changed. *Json fields are JSON strings.
    homeFinanceSyncLog: a
      .model({
        startedAt: a.datetime().required(),
        finishedAt: a.datetime(),
        trigger: a.enum(["CRON", "MANUAL"]),
        status: a.enum(["OK", "PARTIAL", "ERROR", "DRY_RUN"]),
        windowFrom: a.date(),
        windowTo: a.date(),
        accountsChecked: a.integer(),
        txPulled: a.integer(),
        txInserted: a.integer(),
        txUpdated: a.integer(),
        txDuplicate: a.integer(),
        txFailed: a.integer(),
        balancesUpdated: a.integer(),
        errorCount: a.integer(),
        durationMs: a.integer(),
        perAccountJson: a.string(),
        errorsJson: a.string(),
        bridgeErrorsJson: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // Daily balance per account, upserted by every finance-sync run, so
    // the balance chart needs no ledger replay. Derived, never edited.
    homeFinanceAccountSnapshot: a
      .model({
        accountId: a.id().required(),
        date: a.date().required(), // America/Chicago local date
        balance: a.float().required(),
        inflow: a.float().default(0),
        outflow: a.float().default(0),
        txCount: a.integer().default(0),
        capturedAt: a.datetime().required(),
      })
      .identifier(["accountId", "date"])
      .authorization((allow) => [allow.group("home-users")]),

    // Current position in an invested account (BROKERAGE / RETIREMENT),
    // one row per fund or ticker. Ported from gennaroanesi.com's
    // financeHolding, without its live-quote valuation: marketValue is what
    // SimpleFIN reported at the last sync. holdingKey is the upper-cased
    // ticker, or "FUND:<description>" for 401k funds that have none.
    // finance-sync owns SIMPLEFIN rows (creates, updates, deletes sold-out
    // positions); MANUAL rows are never touched by it.
    homeFinanceHolding: a
      .model({
        accountId: a.id().required(),
        holdingKey: a.string().required(),
        ticker: a.string(),
        description: a.string(),
        quantity: a.float().required(),
        marketValue: a.float(),
        costBasisTotal: a.float(), // null when unknown (common for 401k funds)
        avgCostBasis: a.float(),
        source: a.enum(["SIMPLEFIN", "MANUAL"]),
        asOf: a.date(), // SimpleFIN's balance date for marketValue
      })
      .identifier(["accountId", "holdingKey"])
      .authorization((allow) => [allow.group("home-users")]),

    // Each position as it stood on a day: upserted by every finance-sync run
    // for the invested accounts it synced (the last run of the day wins), so
    // a change in shares between two days can be found (a vest, a buy, a
    // sale). A position that sold out gets a quantity 0 row that day. Copied
    // from gennaroanesi.com's financeHoldingSnapshot for the days before
    // (scripts/import-gennaroanesi-snapshots.ts). Derived, never edited.
    homeFinanceHoldingSnapshot: a
      .model({
        accountId: a.id().required(),
        date: a.date().required(), // America/Chicago local date
        holdingKey: a.string().required(),
        ticker: a.string(),
        description: a.string(),
        quantity: a.float().required(),
        price: a.float(), // marketValue / quantity that day
        marketValue: a.float(),
        costBasisTotal: a.float(),
        capturedAt: a.datetime().required(),
      })
      .identifier(["accountId", "date", "holdingKey"])
      .authorization((allow) => [allow.group("home-users")]),

    // What a change in shares was, as the person said on the investment
    // review (lib/finance/position-review.ts): one row per change, id
    // "<accountId>|<holdingKey>|<date>" (the day the new quantity showed).
    // A VEST adds a money-in row "Income: RSUs" in the account for its value
    // (transactionId) and moves the sale rows the detector matched after it
    // off income ("Investments: Sale"; their old categories kept in
    // retaggedJson for undo). Other kinds only record the answer.
    homeFinancePositionReview: a
      .model({
        accountId: a.id().required(),
        holdingKey: a.string().required(),
        ticker: a.string(),
        date: a.date().required(),
        delta: a.float().required(),
        kind: a.enum(["VEST", "BUY", "SELL", "CONTRIBUTION", "EXCHANGE", "MOVED_IN", "MOVED_OUT", "IGNORE"]),
        shares: a.float(),
        price: a.float(),
        value: a.float(),
        transactionId: a.id(),
        retaggedJson: a.string(), // [{ id, category, categorySource }]
        notes: a.string(),
        reviewedBy: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // ── Paychecks ───────────────────────────────────────────────────────
    // One row per paystub per household member, moved here from
    // gennaroanesi.com (its financePaycheck, with person ME/SPOUSE → personId).
    // Feeds the tax outlook and "contributions vs pay". Headline columns are
    // what queries aggregate; the long tail goes in lineItems:
    // [{ name, amount, ytd?, type: PRETAX|POSTTAX|IMPUTED|EMPLOYER_PAID|EARNING|OTHER }].
    // The stub PDF lives at s3KeyPdf (home/finance/paychecks/…).
    homePaycheck: a
      .model({
        personId: a.id().required(),
        payDate: a.date().required(),
        periodStart: a.date(),
        periodEnd: a.date(),
        employer: a.string(),
        gross: a.float().required(), // cash gross; excludes imputed income
        taxableWage: a.float(),
        net: a.float().required(),
        imputedGtl: a.float(),
        fedWh: a.float(),
        stateWh: a.float(),
        oasdi: a.float(),
        medicare: a.float(),
        contrib401k: a.float(),
        contribRoth401k: a.float(),
        contribAfterTax401k: a.float(),
        hsa: a.float(),
        fsa: a.float(),
        medical: a.float(),
        dental: a.float(),
        vision: a.float(),
        ytdGross: a.float(),
        ytdTaxableWage: a.float(),
        ytdFedWh: a.float(),
        ytdOasdi: a.float(),
        ytdMedicare: a.float(),
        ytd401k: a.float(),
        ytdRoth401k: a.float(),
        ytdAfterTax401k: a.float(),
        ytdNet: a.float(),
        // Supplemental wages, kept out of `gross` (they're in taxableWage).
        bonusGross: a.float(),
        rsuGross: a.float(),
        ytdBonusGross: a.float(),
        ytdRsuGross: a.float(),
        supplementalFedWh: a.float(),
        ytdSupplementalFedWh: a.float(),
        // W-4 elections on the stub (settings, not deductions).
        w4FilingStatus: a.string(), // SINGLE | MFJ | MFS | HOH
        w4ExtraWithholding: a.float(),
        w4Dependents: a.float(),
        lineItems: a.json(),
        s3KeyPdf: a.string(),
        source: a.enum(["EMAIL", "UPLOAD", "MANUAL", "IMPORT"]),
        // gennaroanesi.com financePaycheck id for imported rows (re-run safe).
        importRef: a.string(),
        notes: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // Stubs that arrived by email (paychecks@import.cristinegennaro.com →
    // SES → paycheck-processor) wait here for review; unreviewed Claude
    // output never lands in homePaycheck. Kept after import so contentHash
    // still dedups a re-forward.
    homePaycheckInbox: a
      .model({
        draft: a.json(), // extraction JSON (paycheck-extract.ts shape); null on ERROR
        personId: a.id(), // matched from the employee name on the stub
        s3KeyPdf: a.string(),
        filename: a.string(),
        sizeBytes: a.integer(),
        contentHash: a.string(),
        emailFrom: a.string(),
        emailSubject: a.string(),
        receivedAt: a.datetime(),
        status: a.enum(["NEEDS_REVIEW", "ERROR", "IMPORTED", "DISMISSED"]),
        parseError: a.string(),
        paycheckId: a.id(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // ── Invoices ────────────────────────────────────────────────────────
    // Household invoices / receipts / bills, from invoices@import.cristinegennaro.com
    // (SES → invoice-processor) or a PDF upload. The PDF facsimile is the
    // record; extracted fields are Claude's best effort (NEEDS_REVIEW when
    // the total couldn't be read). Ported from gennaroanesi.com.
    homeInvoice: a
      .model({
        vendor: a.string(),
        invoiceNumber: a.string(),
        issueDate: a.date(),
        dueDate: a.date(),
        currency: a.string().default("USD"),
        subtotal: a.float(),
        tax: a.float(),
        total: a.float(),
        items: a.string(), // JSON [{description, qty, unitPrice, amount}]
        category: a.string(),
        spendGroupId: a.id(),
        s3KeyPdf: a.string().required(),
        s3KeyOriginal: a.string(),
        contentHash: a.string(),
        source: a.enum(["EMAIL", "UPLOAD"]),
        emailFrom: a.string(),
        emailSubject: a.string(),
        receivedAt: a.datetime(),
        parseStatus: a.enum(["PARSED", "NEEDS_REVIEW", "ERROR"]),
        parseError: a.string(),
        paid: a.boolean().default(false),
        notes: a.string(),
        // Whose: empty = household. Emailed ones start as the sender's,
        // uploads as the uploader's (lib/finance/invoice-owner.ts).
        ownerPersonIds: a.id().array(),
        // Shown only to its owners, by the apps and ops. Not a database
        // rule: the row stays readable to home-users.
        private: a.boolean(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // Many-to-many: a payment can cover several invoices and an invoice can
    // be paid in parts. amount = this transaction's share (null = all).
    homeInvoiceLink: a
      .model({
        invoiceId: a.id().required(),
        transactionId: a.id().required(),
        amount: a.float(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // ── Net worth: assets and loans ────────────────────────────────────
    // Ported from gennaroanesi.com's financeAsset / financeLoan /
    // financeLoanPayment, reshaped (lib/finance/loans.ts, net-worth.ts,
    // docs/finance-handoff.md):
    // - An asset keeps its value history (homeFinanceAssetValuation), so net
    //   worth can be charted over time; currentValue mirrors the latest.
    // - A loan's balance is its LOAN account's currentBalance (negative =
    //   owed), never a cached copy: SimpleFIN keeps a synced one current,
    //   recorded payments move a manual one. No drift, no corrections.
    // - The amortization schedule is computed, not stored.
    // - loan.assetId is what it's secured by (mortgage → home, auto → car):
    //   equity = value − what its loans owe.

    // Things owned that aren't accounts: the house, cars, collectibles.
    homeFinanceAsset: a
      .model({
        name: a.string().required(),
        type: a.enum(["REAL_ESTATE", "VEHICLE", "COLLECTIBLE", "OTHER"]),
        purchaseValue: a.float(),
        purchaseDate: a.date(),
        currentValue: a.float().required().default(0), // = the latest valuation
        valuedOn: a.date(), // date of that valuation
        // Automatic market value (lib/finance/asset-values.ts): RentCast by
        // address for the house, MarketCheck by VIN + mileage + ZIP for a
        // car, or a depreciation curve from the purchase. Null = by hand.
        // Refreshed monthly by the finance sync and on demand
        // (refreshAssetValues); each refresh is an ESTIMATE valuation.
        valueProvider: a.enum(["RENTCAST", "MARKETCHECK", "DEPRECIATION"]),
        address: a.string(), // "Street, City, State, Zip"
        // Sent with the RentCast call so it comps against the right houses
        // (its own record of the house can be off: 4bd vs 5bd).
        bedrooms: a.integer(),
        bathrooms: a.float(),
        squareFootage: a.integer(),
        vin: a.string(),
        mileage: a.integer(),
        mileageDate: a.date(), // when the mileage was read
        zip: a.string(), // the car's market
        annualDepreciation: a.float(), // 0.15 = loses 15% a year; default for DEPRECIATION
        ownerPersonIds: a.id().array(), // empty = household
        active: a.boolean().default(true), // false once sold or gone
        soldDate: a.date(),
        soldValue: a.float(),
        notes: a.string(),
        sortOrder: a.integer(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // One row per time an asset's value was set (purchase, an estimate, an
    // appraisal, the sale). Read as a step function: the value on a date is
    // the latest row on or before it.
    homeFinanceAssetValuation: a
      .model({
        assetId: a.id().required(),
        date: a.date().required(),
        value: a.float().required(),
        source: a.enum(["PURCHASE", "ESTIMATE", "APPRAISAL", "SALE"]),
        notes: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // Terms of a loan whose balance lives on a LOAN homeFinanceAccount.
    homeFinanceLoan: a
      .model({
        accountId: a.id().required(),
        loanType: a.enum(["MORTGAGE", "AUTO", "STUDENT", "PERSONAL", "HELOC", "OTHER"]),
        lender: a.string(),
        originalPrincipal: a.float().required(),
        interestRate: a.float().required(), // annual, decimal (0.045)
        termMonths: a.integer().required(),
        startDate: a.date(), // origination
        firstPaymentDate: a.date().required(), // payments fall on this day of the month
        // Contractual principal + interest; computed from the terms when empty.
        monthlyPayment: a.float(),
        escrowMonthly: a.float(), // taxes + insurance collected with the payment
        // How interest accrues between payments: MONTHLY (rate/12 per
        // payment, a mortgage) or DAILY (simple interest on the days since
        // the last payment, most auto loans). Null = MONTHLY.
        interestAccrual: a.enum(["MONTHLY", "DAILY"]),
        assetId: a.id(), // what secures it
        // The scheduled transaction that pays it. When the sync links a
        // posted transaction to that schedule, a payment is recorded here
        // automatically (estimated split, until the lender's schedule
        // import confirms it).
        recurringId: a.id(),
        notes: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // A payment made on a loan, split into principal / interest / escrow /
    // fees. On a manual loan account, recording one moves the balance by
    // its principal; a synced account's balance comes from SimpleFIN.
    homeFinanceLoanPayment: a
      .model({
        loanId: a.id().required(),
        date: a.date().required(),
        totalAmount: a.float().required(),
        principal: a.float().required(),
        interest: a.float().required(),
        escrow: a.float(),
        fees: a.float(),
        isExtra: a.boolean().default(false), // principal-only, outside the schedule
        transactionId: a.id(), // the household transaction that paid it, when known
        paymentNumber: a.integer(), // the lender's payment number, from its schedule
        // Where the split came from: typed in, the lender's own schedule
        // (import), or captured from a bank transaction (BANK, estimated).
        source: a.enum(["MANUAL", "LENDER", "BANK"]),
        estimated: a.boolean(), // split was estimated, not taken from a statement
        notes: a.string(),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // Small JSON settings for finance pages (tax outlook inputs per year:
    // prior-year tax, filing status, per-person RSU cadence, 401k what-ifs).
    // key e.g. "tax-outlook:2026".
    homeFinanceSetting: a
      .model({
        key: a.string().required(),
        value: a.json(),
      })
      .identifier(["key"])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Calendar Event ──────────────────────────────────────────────────
    homeCalendarEvent: a
      .model({
        title: a.string().required(),
        description: a.string(),
        startAt: a.datetime().required(),
        endAt: a.datetime(),
        isAllDay: a.boolean().default(false),
        assignedPersonIds: a.id().array(), // empty = household
        recurrence: a.string(),
        location: locationCustomType,
        url: a.string(), // text, not a.url(): AWSURL refuses links iCloud events carry
        reminderMinutes: a.integer(),
        tripId: a.id(),
        // Non-null = from a calendar feed (see homeCalendarFeed); null =
        // native event created in this app. Events from a read-only (ICS)
        // feed can't be edited here, since the next sync would undo it;
        // a two-way feed's (caldavUrl) can (lib/calendar-feeds.ts).
        feedId: a.id(),
        // ICS UID, used as the dedupe key within a feed so re-syncs
        // update rather than duplicate.
        externalUid: a.string(),
        // Two-way feeds only: the CalDAV object's URL and etag, and
        // syncHashOf (lib/calendar-ics.ts) of the fields as last synced.
        // A row whose fields no longer match syncHash has a change the
        // calendar-push Lambda hasn't sent yet.
        externalHref: a.string(),
        externalEtag: a.string(),
        syncHash: a.string(),
        // An event made in the app: which two-way calendar it's sent to
        // (a feed id), or APP_ONLY to keep it in the app. Null = the feed
        // marked writeNewEvents (newEventTarget, lib/calendar-feeds.ts).
        pushToFeedId: a.string(),
      })
      .secondaryIndexes((index) => [index("feedId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Note ─────────────────────────────────────────────────────────────
    // Markdown note attached to a parent entity (task / event / trip).
    // Same polymorphic shape as homeAttachment / homeChecklist /
    // homeReminder. Multi-note per parent — pin as many as needed.
    // Cascade-deleted with the parent.
    homeNote: a
      .model({
        // Both parentType and parentId are optional so notes can be
        // standalone (no linked entity). When set, parentId points at a
        // task / event / trip / medical visit / health provider row.
        parentType: a.enum(["TASK", "EVENT", "TRIP", "VISIT", "PROVIDER"]),
        parentId: a.id(),
        title: a.string(), // optional headline; rest of the note is markdown
        content: a.string().required(),
        // PAGE: content is a self-contained HTML page shown in a sandboxed
        // frame (lib/note-page.ts); null / MARKDOWN = markdown.
        format: a.enum(["MARKDOWN", "PAGE"]),
        // A page's saved widget state (its localStorage / hh.save), JSON.
        pageState: a.json(),
        createdBy: a.string(),
        // Whose note: empty = household (everyone's), like a task's
        // assignedPersonIds. A person filter shows theirs + the household's
        // (lib/note-owners.ts).
        ownerPersonIds: a.id().array(),
      })
      .secondaryIndexes((index) => [index("parentId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Usage ─────────────────────────────────────────────────────────────
    // One row per page / screen opened, web and phone (lib/usage-log.ts),
    // read back by get_usage_report (/admin/usage). `screen` is the route
    // pattern (/trips/[id]), never a concrete id. Partitioned by month for
    // the index; DynamoDB deletes a row once `expiresAt` (epoch seconds,
    // TTL set in backend.ts) passes, a year after it was logged.
    // ── Location (docs/location.md, lib/location.ts) ─────────────────────
    // Places the household cares about (home, work, daycare, stores). The
    // phone watches them as iOS geofences and reports arrivals / departures
    // through report_location.
    homePlace: a
      .model({
        name: a.string().required(),
        kind: a.enum(["HOME", "WORK", "CARE", "SCHOOL", "STORE", "GYM", "FAMILY", "OTHER"]),
        latitude: a.float().required(),
        longitude: a.float().required(),
        radiusMeters: a.integer(), // null = 150
        address: a.string(),
        notes: a.string(),
      })
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")]),

    // Where each person is now: one row per person (id = homePerson.id).
    // Only the latest position is kept, overwritten on every report: there
    // is no trail. Paused sharing clears it.
    homePersonLocation: a
      .model({
        personId: a.string().required(),
        sharing: a.enum(["ON", "PAUSED"]),
        placeId: a.string(), // the place they're at, null = away
        placeName: a.string(),
        arrivedAt: a.datetime(),
        lastPlaceId: a.string(), // the last place they left
        lastPlaceName: a.string(),
        leftAt: a.datetime(),
        latitude: a.float(),
        longitude: a.float(),
        accuracyMeters: a.float(),
        positionAt: a.datetime(),
        reportedAt: a.datetime(),
        // Opt-in trail: keep every position for this many days
        // (homeLocationPoint); null / 0 = no trail.
        trailDays: a.integer(),
        trailAt: a.datetime(), // the newest point kept
      })
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")]),

    // A person's trail, only when they opted in (homePersonLocation.trailDays):
    // every position the phone got, kept that many days (DynamoDB TTL on
    // expiresAt, backend.ts). Turning the trail off deletes it.
    homeLocationPoint: a
      .model({
        personId: a.string().required(),
        at: a.datetime().required(),
        latitude: a.float().required(),
        longitude: a.float().required(),
        accuracyMeters: a.float(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [index("personId").sortKeys(["at"])])
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")]),

    // One row per location report from a phone, to understand what tracking
    // costs in battery: the collection mode, battery level / charging / Low
    // Power Mode, and fixes received since the last report. Kept 30 days
    // (DynamoDB TTL on expiresAt, backend.ts); read with get_location_log.
    homeLocationLog: a
      .model({
        personId: a.string().required(),
        at: a.datetime().required(),
        mode: a.string(), // rough | place | moving (mobile/lib/location-tracking.ts)
        trigger: a.string(), // position | geofence | open | start
        batteryLevel: a.float(), // 0–1; null on builds without expo-battery
        batteryState: a.string(), // charging | full | unplugged | unknown
        lowPowerMode: a.boolean(),
        fixes: a.integer(), // positions iOS handed the app since the last report
        trailPoints: a.integer(), // trail points sent with this report
        appVersion: a.string(),
        permission: a.string(), // iOS location permission: always | whenInUse | none
        appState: a.string(), // active | background | inactive when the report was made
        updatesRunning: a.boolean(), // position updates registered with iOS
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [index("personId").sortKeys(["at"])])
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")]),

    // Arrivals at and departures from places, kept 30 days (DynamoDB TTL on
    // expiresAt, backend.ts).
    homeLocationEvent: a
      .model({
        personId: a.string().required(),
        placeId: a.string().required(),
        placeName: a.string(),
        kind: a.enum(["ENTER", "EXIT"]),
        at: a.datetime().required(),
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [index("personId").sortKeys(["at"])])
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")]),

    homeUsageEvent: a
      .model({
        username: a.string().required(), // Cognito username = homePerson.cognitoUsername
        platform: a.enum(["WEB", "IOS", "ANDROID"]),
        screen: a.string().required(),
        at: a.datetime().required(),
        month: a.string().required(), // "2026-11" (UTC), the index partition
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [index("month").sortKeys(["at"])])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Calendar Feeds ────────────────────────────────────────────────────
    // External ICS subscription sources (e.g. a shared iCloud calendar
    // published as webcal). Synced every 15 minutes by the ics-sync
    // Lambda, which parses the feed and upserts homeCalendarEvent rows
    // keyed on (feedId, externalUid). One-way: changes made in the
    // source propagate in; edits in this app are blocked.
    homeCalendarFeed: a
      .model({
        name: a.string().required(),
        // webcal:// is rewritten to https:// by the sync handler.
        url: a.string().required(),
        // Hex colour used for rendering imported events on the
        // calendar so they're visually distinct from native ones.
        color: a.string(),
        active: a.boolean().default(true),
        lastSyncedAt: a.datetime(),
        // Populated with the error message on a failed sync; cleared
        // on the next successful run.
        lastSyncError: a.string(),
        // How many events are currently imported from this feed.
        // Maintained by the sync for the admin UI.
        eventCount: a.integer(),
        // Who the feed's events belong to (lib/calendar-feeds.ts): ASK
        // (null) = assign each event by hand, HOUSEHOLD, or PEOPLE =
        // ownerPersonIds. A per-event assignment still wins.
        ownerMode: a.string(),
        ownerPersonIds: a.id().array(),
        // Which features read this feed (FEED_USES: CALENDAR, WEEK,
        // SUMMARY, AGENT). Empty = all of them.
        uses: a.string().array(),
        // Two-way: the CalDAV calendar collection behind this feed (set by
        // scripts/setup-icloud-caldav.ts). ics-sync reads it over CalDAV
        // instead of `url`, and calendar-push writes app edits back.
        caldavUrl: a.string(),
        // Events created in the app go to this calendar (one feed at most).
        writeNewEvents: a.boolean(),
        // Two-way: new app events for these people go here instead when no
        // calendar is picked (the Baby calendar: the baby). newEventsFeedFor,
        // lib/calendar-feeds.ts.
        newEventPersonIds: a.id().array(),
        // Read-only feeds: names given here to the calendar's meetings,
        // { seriesKey: title } (a busy-only work calendar calls everything
        // "Busy"); the sync keeps them (titleOverridesOf, lib/calendar-feeds.ts).
        titleOverrides: a.json(),
        // ics-sync's change checks: the file + renames last applied
        // (pullIcsFeed) and a two-way calendar's CalDAV ctag, so a run with
        // nothing new skips the feed.
        contentHash: a.string(),
        caldavCtag: a.string(),
      })
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Photo ──────────────────────────────────────────────────────────
    // Photos uploaded to the cristinegennaro.com bucket under
    // home/photos/... Stored with UUID filenames to avoid guessability.
    // Album photos live at home/photos/albums/{albumId}/{uuid}.{ext},
    // unfiled (no album) at home/photos/unfiled/{uuid}.{ext}.
    homePhoto: a
      .model({
        s3key: a.string().required(), // full S3 key (relative to bucket)
        originalFilename: a.string(), // e.g. "IMG_1234.JPG"
        contentType: a.string(), // e.g. "image/jpeg"
        sizeBytes: a.integer(),
        width: a.integer(),
        height: a.integer(),
        takenAt: a.datetime(), // from EXIF DateTimeOriginal
        // GPS coordinates extracted from EXIF (decimal degrees)
        latitude: a.float(),
        longitude: a.float(),
        altitude: a.float(),
        exifData: a.json(),
        uploadedBy: a.string(),
        caption: a.string(),
        isFavorite: a.boolean().default(false),
        // Source provider for imports (e.g. "lightroom"). Lets us dedup
        // re-runs of the import script via the asset id below.
        sourceProvider: a.string(),
        sourceAssetId: a.string(),
        // Many-to-many membership in albums via the homeAlbumPhoto join
        albums: a.hasMany("homeAlbumPhoto", "photoId"),
      })
      .secondaryIndexes((index) => [index("takenAt"), index("sourceAssetId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Album ──────────────────────────────────────────────────────────
    // Named collection of photos. Albums can optionally link to one or
    // more trips so the trip detail page can surface them automatically.
    homeAlbum: a
      .model({
        name: a.string().required(),
        description: a.string(),
        coverPhotoId: a.id(), // optional FK → homePhoto for the album thumbnail
        tripIds: a.id().array(), // optional FK array → homeTrip
        createdBy: a.string(),
        // Future Lightroom integration
        lightroomAlbumId: a.string(),
        lightroomLastSyncedAt: a.datetime(),
        photos: a.hasMany("homeAlbumPhoto", "albumId"),
      })
      .authorization((allow) => [allow.group("home-users")]),

    // ── AlbumPhoto (junction) ──────────────────────────────────────────
    // Many-to-many between albums and photos. A photo can belong to
    // multiple albums.
    homeAlbumPhoto: a
      .model({
        albumId: a.id().required(),
        photoId: a.id().required(),
        sortOrder: a.integer().default(0),
        album: a.belongsTo("homeAlbum", "albumId"),
        photo: a.belongsTo("homePhoto", "photoId"),
      })
      .secondaryIndexes((index) => [index("albumId"), index("photoId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── PersonFace (Rekognition enrollment) ─────────────────────────────
    // One row per face vector enrolled in the Rekognition collection for
    // a household member. A person can have multiple enrolled faces
    // (different angles, glasses on/off, etc) — when matching we accept a
    // hit on any of them.
    homePersonFace: a
      .model({
        personId: a.id().required(),
        // Rekognition FaceId returned by IndexFaces. Used to match
        // SearchFacesByImage hits back to a person.
        rekognitionFaceId: a.string().required(),
        // Optional: which photo this enrollment was created from (so we
        // can show the source thumbnail in the admin UI).
        enrolledFromPhotoId: a.id(),
        // Detection confidence at enrollment time (0-100).
        confidence: a.float(),
      })
      .secondaryIndexes((index) => [
        index("personId"),
        index("rekognitionFaceId"),
      ])
      .authorization((allow) => [
        allow.group("home-users"),
        // Schema-level allow.resource(faceDetector) is not enough on its
        // own — Amplify Gen 2 treats per-model auth rules as exclusive,
        // so we need an explicit IAM/identity-pool grant here for the
        // face-detector lambda to read the index. Same pattern as
        // homeOutboundMessage which is queried by the daily-summary lambda.
        allow.authenticated("identityPool"),
      ]),

    // ── PhotoFace (detected face on a photo) ────────────────────────────
    // One row per face detected on a photo by the face-detection lambda.
    // personId is null when the face was detected but not matched to any
    // enrolled person (admin can later assign it via /admin/faces).
    homePhotoFace: a
      .model({
        photoId: a.id().required(),
        // Optional FK → homePerson. Null until matched.
        personId: a.id(),
        // The Rekognition FaceId for the matched homePersonFace, if any.
        rekognitionFaceId: a.string(),
        // Match score 0-100 from SearchFacesByImage. Null if unmatched.
        similarity: a.float(),
        // BoundingBox from Rekognition: { Width, Height, Left, Top } in
        // image-relative coords (0-1). Used to draw the face rectangle.
        boundingBox: a.json(),
      })
      .secondaryIndexes((index) => [
        index("photoId"),
        index("personId"),
      ])
      .authorization((allow) => [
        allow.group("home-users"),
        // See note on homePersonFace above — face-detector lambda needs
        // explicit IAM access to write detected faces.
        allow.authenticated("identityPool"),
      ]),

    // ── Camera events (doorbell / Unifi Protect through Home Assistant) ──
    // One row per ring / person / package / vehicle Home Assistant reports
    // (record_camera_event, lib/ops/cameras.ts): a snapshot under
    // home/cameras/events/, who it was (an enrolled household face, a
    // visitor, or nobody recognizable). Partitioned by month for the index
    // (newest first). Rows and their snapshots are deleted after 90 days by
    // the op itself (purgeOldCameraData), so the file goes with the row.
    homeCameraEvent: a
      .model({
        camera: a.string().required(), // HA camera entity, e.g. camera.front_door_high
        cameraName: a.string(),
        area: a.string(), // HA area of the camera (map room)
        kind: a.enum(["RING", "PERSON", "PACKAGE", "VEHICLE", "ANIMAL", "MOTION"]),
        occurredAt: a.datetime().required(),
        month: a.string().required(), // "2026-12" (UTC), the index partition
        snapshotKey: a.string(),
        // Who: an enrolled face (homePerson), else a visitor row.
        personId: a.id(),
        visitorId: a.id(),
        similarity: a.float(),
        faceCount: a.integer(),
        problem: a.string(), // why there's no snapshot / face (Home Assistant's answer, storage…)
        // Whether the picture backs Unifi's detection (lib/cameras.ts
        // confirmDetection): false = nothing seen (no push, hidden by
        // default), null = not checked (rings, packages). labels = what was
        // in it ("Person 98%, Plant 91%").
        confirmed: a.boolean(),
        labels: a.string(),
        // Home Assistant's attributes of the trigger (Unifi's event_id…), secrets dropped.
        haAttributes: a.json(),
        summary: a.string(), // "Cristine at Front door", "Package at Front door"
        notified: a.boolean(),
      })
      .secondaryIndexes((index) => [index("month").sortKeys(["occurredAt"]), index("visitorId")])
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")]),

    // A face that isn't anyone enrolled, from the cameras only (its own
    // Rekognition collection, never the photos one). Kept 30 days unless it
    // comes back on 3 different days within 30 days: then it's FREQUENT and
    // kept until someone names it (NAMED: a contact or business, "UPS
    // driver") or dismisses it (deleted with its faces). lib/cameras.ts.
    homeCameraVisitor: a
      .model({
        status: a.enum(["UNKNOWN", "FREQUENT", "NAMED"]),
        name: a.string(),
        contactId: a.id(), // homePerson (contact book)
        businessId: a.id(), // homeBusiness (UPS)
        faceIds: a.string().array(), // Rekognition FaceIds in the visitors collection
        sightingDays: a.string().array(), // distinct local days seen, YYYY-MM-DD
        firstSeenAt: a.datetime(),
        lastSeenAt: a.datetime(),
        lastEventId: a.id(),
        photoKey: a.string(), // home/cameras/visitors/<id>.jpg, kept while the visitor is
        notifyOnArrival: a.boolean(), // a named visitor: still send a notification
      })
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")]),

    // ── Home Assistant Device ───────────────────────────────────────────
    // Cached catalog of Home Assistant entities we care about. Populated
    // by the hass-sync Lambda (daily + on-demand). The /devices page and
    // the agent read from this cache instead of hitting HA on every
    // request. Last known state is also cached here for quick reads.
    homeDevice: a
      .model({
        entityId: a.string().required(), // e.g. "climate.living_room"
        friendlyName: a.string(),
        domain: a.string(), // "climate" | "lock" | "cover" | "camera" | "switch" | "sensor" | ...
        area: a.string(), // e.g. "Living Room"
        // HA's device-registry id for the entity's parent device.
        // Different from entityId — one device (a Z-Wave bulb, say)
        // hosts many entities (light + signal_strength + button).
        // Populated by hass-sync via the template API. Used by the
        // mobile long-press → Companion deep-link, which opens
        // homeassistant://navigate/config/devices/device/<id>.
        haDeviceId: a.string(),
        // Sensitivity tier, set manually per device during enrollment.
        // Drives the risk matrix in lib/devicePolicy.ts. Only a mirror for
        // the pages: the enforced tier is lib/device-tiers-server.ts (Secrets
        // Manager), written by /api/devices/sensitivity after Duo.
        sensitivity: a.enum(["READ_ONLY", "LOW", "MEDIUM", "HIGH"]),
        // Whether this device appears on the /devices dashboard. Auto-set
        // to true for climate/lock/cover/camera domains on first sync.
        isPinned: a.boolean().default(false),
        // Last raw HA state blob (state string + attributes).
        lastState: a.json(),
        lastSyncedAt: a.datetime(),
      })
      .secondaryIndexes((index) => [index("entityId"), index("domain")])
      .authorization((allow) => [
        allow.group("home-users"),
        // Schema-level allow.resource(hassSync) is not enough on its
        // own — Amplify Gen 2 treats per-model auth rules as exclusive,
        // so we need an explicit IAM/identity-pool grant here for the
        // hass-sync lambda to write device state. Same pattern as
        // homePersonFace / homePhotoFace which the face-detector writes.
        allow.authenticated("identityPool"),
      ]),

    // ── Document ──────────────────────────────────────────────────────────
    // Household document vault. Identity docs (passport, license, green
    // card), metadata-only entries (KTN, Global Entry), and insurance docs.
    // File reads are Duo-Push-gated at the agent tool layer (see wave 2).
    // The metadata itself (titles, types, expiration dates) is readable
    // without a challenge — only documentNumber and s3Key require Duo
    // approval before being surfaced, and not even those when
    // isSensitive is false.
    homeDocument: a
      .model({
        title: a.string().required(),
        type: a.enum([
          "ID",
          "INSURANCE",
          "TAX",
          "MEDICAL",
          "TRAVEL",
          "FINANCIAL",
          "PROPERTY", // house papers: plot plan, floor plans, deed, survey, warranty
          "OTHER",
        ]),
        // PERSONAL → ownerPersonId must be set. HOUSEHOLD → shared among all
        // home-users (e.g., home/auto insurance, marriage certificate).
        scope: a.enum(["PERSONAL", "HOUSEHOLD"]),
        ownerPersonId: a.id(),
        issuer: a.string(),
        // TOTP/Duo-gated at the agent tool layer. Never returned in
        // list_documents responses — only by verify_auth_and_get_link.
        documentNumber: a.string(),
        issuedDate: a.date(),
        expiresDate: a.date(),
        // Null for metadata-only entries (KTN, Global Entry number with no
        // file to upload).
        s3Key: a.string(),
        contentType: a.string(),
        sizeBytes: a.integer(),
        originalFilename: a.string(),
        notes: a.string(),
        uploadedBy: a.string(),
        // false = opening it needs no Duo / Face ID (floor plans,
        // warranties). Unset counts as sensitive (lib/documents.ts).
        isSensitive: a.boolean(),
      })
      .secondaryIndexes((index) => [
        index("ownerPersonId"),
        index("type"),
        index("expiresDate"),
      ])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── PersonAuth ─────────────────────────────────────────────────────────
    // Links a homePerson to their Duo username for Duo Push-based document
    // vault access. One row per enrolled person. Wave 2 adds the actual Duo
    // Auth API integration; wave 1 just stores the mapping so the /security
    // page can let users link themselves.
    homePersonAuth: a
      .model({
        personId: a.id().required(),
        // Duo username as configured in the Duo admin dashboard. Used by
        // the Auth API preauth/auth calls.
        duoUsername: a.string().required(),
        enrolledAt: a.datetime(),
        lastUsedAt: a.datetime(),
      })
      .secondaryIndexes((index) => [index("personId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── PendingAuthChallenge ──────────────────────────────────────────────
    // Short-lived (5 min) row created when a user requests a document via
    // agent tool. Wave 2 verifies Duo Push approval against this row.
    homePendingAuthChallenge: a
      .model({
        // "wa:<chatJid>" or "web:<convId>" — uniquely identifies the
        // conversation that started the request so the agent can match
        // approval to request.
        conversationKey: a.string().required(),
        personId: a.id().required(),
        documentId: a.id().required(),
        attemptsRemaining: a.integer().default(3),
        expiresAt: a.datetime().required(),
      })
      .secondaryIndexes((index) => [index("conversationKey")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── DocumentAccessLog ─────────────────────────────────────────────────
    // Append-only audit of every document access attempt, for transparency
    // and security review. Wave 2 wires up the writes.
    homeDocumentAccessLog: a
      .model({
        documentId: a.id().required(),
        personId: a.id(),
        channel: a.enum(["WA", "WEB"]),
        action: a.enum([
          "LIST_METADATA",
          "DOWNLOAD_REQUEST",
          "AUTH_APPROVED",
          "AUTH_DENIED",
          "LINK_ISSUED",
        ]),
        result: a.enum(["SUCCESS", "DENIED", "FAILED"]),
        error: a.string(),
      })
      .secondaryIndexes((index) => [
        index("documentId"),
        index("personId"),
      ])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Home Assistant Device Action (audit log) ────────────────────────
    // Scaffold for v2 — the /devices page and agent will write here on
    // every control attempt (success, fail, or denied by policy). Not
    // written to in v1 (read-only), but defined now so v2 doesn't need a
    // schema migration.
    homeDeviceAction: a
      .model({
        personId: a.id(),
        entityId: a.string().required(),
        action: a.string().required(), // e.g. "set_temperature", "lock", "unlock"
        params: a.json(),
        origin: a.enum(["UI", "AGENT"]),
        senderHomeWifi: a.boolean(),
        elevatedSession: a.boolean(),
        result: a.enum(["SUCCESS", "FAILED", "DENIED"]),
        error: a.string(),
      })
      .secondaryIndexes((index) => [index("entityId"), index("personId")])
      .authorization((allow) => [
        allow.group("home-users"),
        // v2 will have the hass-control lambda writing here on every
        // control attempt. Same per-model auth fix as homeDevice.
        allow.authenticated("identityPool"),
      ]),

    // ── Sync HA devices mutation ────────────────────────────────────────
    // Invokes the hass-sync Lambda on demand. Used by the /devices page
    // "Refresh" button and the agent. Same auth pattern as invokeHomeAgent.
    syncHomeDevices: a
      .mutation()
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ])
      .arguments({})
      .returns(
        a.customType({
          synced: a.integer().required(),
          hassAvailable: a.boolean().required(),
          error: a.string(),
        })
      )
      .handler(a.handler.function(hassSync)),

    // Manual trigger for the ICS feed sync, on top of the every-15-min
    // EventBridge schedule. Wired to the same icsSync Lambda — when the
    // user adds or edits a feed and doesn't want to wait, the admin
    // page can fire this.
    syncCalendarFeeds: a
      .mutation()
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ])
      .arguments({})
      .returns(
        a.customType({
          feedCount: a.integer().required(),
          totalEvents: a.integer().required(),
          created: a.integer().required(),
          updated: a.integer().required(),
          deleted: a.integer().required(),
          errors: a.string().array(),
        })
      )
      .handler(a.handler.function(icsSync)),

    // ── Attachment ───────────────────────────────────────────────────────
    // Generic file attachment linked to any parent entity via a polymorphic
    // parentType + parentId pair. Files live in S3 under
    // home/attachments/{parentType}/{parentId}/{uuid}.{ext}.
    homeAttachment: a
      .model({
        // INBOUND_MESSAGE / OUTBOUND_MESSAGE let the bot treat WA
        // attachments (images, PDFs, future video/audio) polymorphically —
        // no schema changes needed per new media type.
        parentType: a.enum([
          "TRIP",
          "TRIP_LEG",
          "RESERVATION",
          "EVENT",
          "TASK",
          "INBOUND_MESSAGE",
          "OUTBOUND_MESSAGE",
          // Health records: ultrasound clips/stills, scans, recordings,
          // lab report PDFs. A LAB_RESULT attachment hangs off one row of
          // the panel; the /health page lists it for the whole panel.
          "VISIT",
          "LAB_RESULT",
          "CARE_ITEM",
          "PREGNANCY",
          "PERSON",
          "PET",
          "PET_MEDICATION",
          "PET_VACCINE",
        ]),
        parentId: a.id().required(),
        s3Key: a.string().required(),
        filename: a.string().required(),
        contentType: a.string(), // e.g. "image/jpeg", "application/pdf", "video/mp4", "audio/mpeg"
        sizeBytes: a.integer(),
        caption: a.string(),
        uploadedBy: a.string(), // "ui" | "agent" | person name
      })
      .secondaryIndexes((index) => [index("parentId")])
      .authorization((allow) => [
        allow.group("home-users"),
        // WA bot (ECS task role) and agent Lambda both write attachments
        // linked to inbound/outbound messages. Same IAM pattern as
        // homeOutboundMessage / homeInboundMessage.
        allow.authenticated("identityPool"),
      ]),

    // ── Shopping ────────────────────────────────────────────────────────
    // Multiple named lists (e.g. "Supermarket", "Home Depot"), each with items.
    homeShoppingList: a
      .model({
        name: a.string().required(),
        emoji: a.string(),
        sortOrder: a.integer().default(0),
        isArchived: a.boolean().default(false),
        archivedAt: a.datetime(),
        items: a.hasMany("homeShoppingItem", "listId"),
      })
      .authorization((allow) => [allow.group("home-users")]),

    homeShoppingItem: a
      .model({
        listId: a.id().required(),
        list: a.belongsTo("homeShoppingList", "listId"),
        name: a.string().required(),
        quantity: a.string(),
        notes: a.string(),
        isChecked: a.boolean().default(false),
        checkedAt: a.datetime(),
        addedBy: a.string(),
        sortOrder: a.integer().default(0),
      })
      .secondaryIndexes((index) => [index("listId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Checklist ──────────────────────────────────────────────────────────
    // Generic checklist that attaches to any entity via entityType + entityId.
    // An entity can have multiple checklists (e.g. a trip might have
    // "packing list" and "pre-departure checklist").
    homeChecklist: a
      .model({
        entityType: a.enum([
          "TRIP",
          "EVENT",
          "DOCUMENT",
          "TASK",
          "PREGNANCY",
          "TEMPLATE",
          "OTHER",
        ]),
        entityId: a.id().required(),
        name: a.string().required(),
        sortOrder: a.integer().default(0),
        // Soft-hide flag. Existing rows have this unset (null) which
        // callers treat as "active", so no backfill required — every
        // filter reads `isArchived === true` explicitly.
        isArchived: a.boolean().default(false),
        archivedAt: a.datetime(),
        // TEMPLATE only: copied onto every trip automatically (lib/trip-prep.ts).
        autoAttachTrips: a.boolean(),
        // On a copy made by trip prep: the template it came from, so it's
        // attached once per trip.
        sourceTemplateId: a.id(),
        items: a.hasMany("homeChecklistItem", "checklistId"),
      })
      .secondaryIndexes((index) => [
        index("entityType"),
        index("entityId"),
      ])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Checklist Item ─────────────────────────────────────────────────────
    homeChecklistItem: a
      .model({
        checklistId: a.id().required(),
        checklist: a.belongsTo("homeChecklist", "checklistId"),
        text: a.string().required(),
        // Optional section grouping within a checklist (e.g. "Clothes",
        // "Gear", "Documents" within a packing list). Items with the same
        // section string render under a shared heading. Null = ungrouped.
        section: a.string(),
        isDone: a.boolean().default(false),
        doneAt: a.datetime(),
        sortOrder: a.integer().default(0),
      })
      .secondaryIndexes((index) => [index("checklistId")])
      .authorization((allow) => [allow.group("home-users")]),

    // ── Inbound Message ──────────────────────────────────────────────────
    // Every WhatsApp message the bot receives is logged here before the
    // agent Lambda is invoked asynchronously. Provides:
    //   1. An idempotency key so Lambda async-invoke retries don't
    //      double-process (conditional write PENDING → PROCESSING).
    //   2. A structured, queryable audit trail for debugging "why didn't
    //      the bot respond to X?" — better than grepping CloudWatch.
    //   3. Correlation: agentLambdaRequestId links back to CloudWatch logs;
    //      outboundMessageId links to the delivered response.
    //
    // Attachments (images, PDFs, future video/audio) are stored as
    // homeAttachment rows with parentType="INBOUND_MESSAGE" so the bot
    // doesn't need to care about media type at the schema level.
    homeInboundMessage: a
      .model({
        // Stable WhatsApp message ID (msg.key.id). Used as a soft
        // idempotency hint in addition to the status lock.
        waMessageId: a.string().required(),
        chatJid: a.string().required(),
        senderJid: a.string().required(), // @lid or @s.whatsapp.net
        senderJidAlt: a.string(), // phone-based alt JID (for @lid messages)
        senderName: a.string(),
        senderPersonId: a.id(),
        channel: a.enum(["WA_GROUP", "WA_DM"]),
        text: a.string(),
        // IGNORED: the bot got it but didn't hand it to Janet (ignoredReason
        // says why). The message log (lib/janet-log.ts) reads these.
        status: a.enum(["PENDING", "PROCESSING", "RESPONDED", "FAILED", "IGNORED"]),
        ignoredReason: a.string(),
        outboundMessageId: a.id(),
        agentLambdaRequestId: a.string(),
        error: a.string(),
        processingStartedAt: a.datetime(),
        respondedAt: a.datetime(),
        // retry_janet_message runs it again (count + when).
        retryCount: a.integer(),
        retriedAt: a.datetime(),
        // Epoch seconds; DynamoDB TTL (backend.ts) clears rows after 90 days.
        expiresAt: a.integer(),
      })
      .secondaryIndexes((index) => [index("status"), index("waMessageId")])
      .authorization((allow) => [
        allow.group("home-users"),
        // WA bot (ECS task role) creates rows; agent Lambda (via its exec
        // role's identityPool auth) reads + updates status.
        allow.authenticated("identityPool"),
      ]),

    // ── Outbound Message ─────────────────────────────────────────────────
    // Generic delivery queue. Anything that needs to notify the household
    // (daily summaries, reminders, ad-hoc alerts) writes a row here; the
    // WhatsApp bot polls for PENDING rows and sends them. Decouples message
    // composition from delivery so the composer can run even if the bot is
    // offline — the message waits in the queue.
    //
    // Attachments (images, PDFs) are stored as homeAttachment rows with
    // parentType="OUTBOUND_MESSAGE"; the bot's outbound poller queries
    // them after sending the text and delivers each via the appropriate
    // WA media message type (image / document / future video).
    homeOutboundMessage: a
      .model({
        channel: a.enum(["WHATSAPP"]),
        // GROUP → bot sends to its configured default group JID (or groupJid
        // if set). PERSON → bot resolves personId → person.phoneNumber → DM.
        target: a.enum(["GROUP", "PERSON"]),
        personId: a.id(),
        groupJid: a.string(), // optional override for GROUP target
        text: a.string().required(),
        status: a.enum(["PENDING", "SENT", "FAILED"]),
        // Free-form label for filtering / dedupe, e.g. "daily_summary",
        // "task_reminder", "ad_hoc".
        kind: a.string(),
        sentAt: a.datetime(),
        error: a.string(),
        // Set when this message originated from a reminder sweep. Indexed
        // so the sweep can efficiently query "last N messages for this
        // reminder" to inject into the Haiku composition context.
        sourceReminderId: a.id(),
        // Which items within the reminder were bundled into this message.
        // Enables per-item acknowledgement in v2 ("I took the B12 but not
        // the Omega-3"). Array of item ids from reminder.items.
        sourceReminderItemIds: a.string().array(),
      })
      .secondaryIndexes((index) => [index("status"), index("sourceReminderId")])
      .authorization((allow) => [
        allow.group("home-users"),
        // WhatsApp bot (ECS task role) accesses this model directly via
        // IAM-signed GraphQL — same pattern as invokeHomeAgent.
        allow.authenticated("identityPool"),
      ]),

    // ── Push subscription ────────────────────────────────────────────────
    // One row per device that wants Expo Push notifications. Created /
    // refreshed by the mobile app on launch; consumed by the future
    // expo-push-deliver Lambda which fans homeOutboundMessage rows out
    // to native push in addition to (or instead of) WhatsApp.
    //
    // expoPushToken can change when a device reinstalls / restores
    // backups, so the upsert key is (personId, deviceLabel). The GSI on
    // personId lets the deliverer fan messages out to all of a person's
    // devices in one query.
    homePushSubscription: a
      .model({
        personId: a.id().required(),
        expoPushToken: a.string().required(),
        deviceLabel: a.string(), // e.g. "Alex's iPhone"
        platform: a.enum(["IOS", "ANDROID"]),
        lastSeenAt: a.datetime(),
      })
      .secondaryIndexes((index) => [index("personId")])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Reminder ──────────────────────────────────────────────────────────
    // Generic persistent reminder. Fires on a schedule, delivers to a
    // person or group via the outbound message queue. Replaces the old
    // EventBridge-per-schedule + SNS approach with a single reminder-sweep
    // Lambda that runs every 5 min and handles all reminders uniformly.
    //
    // Items model: a reminder is ALWAYS a collection of items, even for
    // simple single-item reminders. Each item has its own schedule (RRULE
    // or one-shot datetime). The sweep bundles items that are due in the
    // same firing window into one message. When useLlm=true, Haiku
    // composes the message text from the due items + recent message
    // history; when false, items are deterministically concatenated.
    //
    // Shape of each item in the `items` array:
    //   {
    //     id: string           — uuid, stable across edits
    //     name: string         — "Vitamin B12", "Take out the trash"
    //     notes?: string       — "take with food"
    //     firesAt?: string     — ISO datetime, for one-shot items
    //     rrule?: string       — RRULE string, for recurring items
    //     startDate?: string   — ISO date, earliest allowed fire
    //     endDate?: string     — ISO date, latest allowed fire
    //     lastFiredAt?: string — ISO datetime, set by sweep after each fire
    //   }
    // Exactly one of firesAt or rrule should be set per item.

    // ── Settings (singleton) ─────────────────────────────────────────────
    // Household-level configuration. By convention we only ever keep ONE
    // row here — the UI fetches the first row and treats it as the
    // global config. Lambdas do the same.
    //
    // Currently just the household timezone; designed to grow (default
    // airport ICAO, daily summary hour, etc).
    homeSettings: a
      .model({
        // IANA timezone name, e.g. "America/Chicago". Used by the reminder
        // sweep + daily summary to interpret picker-entered BYHOUR values
        // as household-local time. Falls back to "America/Chicago" if no
        // settings row exists.
        householdTimezone: a.string().required(),
        // The household WhatsApp group the bot posts GROUP messages to and
        // answers @-mentions in (picked on Settings → WhatsApp from the
        // groups the bot is in; falls back to the WHATSAPP_GROUP_JID env).
        whatsappGroupJid: a.string(),
      })
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // What the WhatsApp bot reports about itself (one row, id "whatsapp"),
    // written by the bot on every change and once a minute: Settings →
    // WhatsApp reads it, and draws the QR from `qr` while it waits for a
    // scan. heartbeatAt going stale = the bot is down.
    homeBotStatus: a
      .model({
        status: a.string(),
        waitingForScan: a.boolean(),
        qr: a.string(),
        qrUpdatedAt: a.datetime(),
        loggedOut: a.boolean(),
        startedAt: a.datetime(),
        heartbeatAt: a.datetime(),
        connectedAt: a.datetime(),
        disconnectedAt: a.datetime(),
        lastDisconnectReason: a.string(),
        lastInboundAt: a.datetime(),
        lastOutboundAt: a.datetime(),
        // The bot's own number, and the groups it's in ([{ id, subject }]).
        phoneNumber: a.string(),
        groups: a.json(),
        // The group it posts to right now (settings, else env), or null.
        groupJid: a.string(),
      })
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")]),

    // A reminder: one schedule and one message (lib/reminders.ts). When:
    // scheduledAt once, or rrule (local time) between startDate and endDate,
    // or offsetMinutes before each trip / flight / hotel (relativeTo;
    // firedFor = what it already sent for). What: message, a built-in
    // (contentKind) or a prompt Janet writes it from. Where: channels
    // (PUSH / WHATSAPP / EMAIL; empty = the person's defaults).
    homeReminder: a
      .model({
        name: a.string().required(),
        // Legacy compound reminders' items (new reminders don't have any).
        items: a.json(),
        // Legacy: rephrase items with Haiku.
        useLlm: a.boolean().default(false),
        message: a.string(),
        contentKind: a.string(),
        prompt: a.string(),
        // The content as building blocks (lib/reminder-blocks.ts): ordered
        // sections, each fed by one of Janet's read tools; with `prompt` as
        // the master prompt, Janet writes the message at send time.
        blocks: a.json(),
        // Where tapping its phone notification goes: a web path ("/week",
        // "/finance/budget"), opened on the phone through lib/deep-link.ts.
        // Empty = the trip / flight / hotel it's for, or what it belongs to
        // (parentType / parentId); see reminderLink in lib/reminders.ts.
        link: a.string(),
        channels: a.string().array(),
        rrule: a.string(),
        startDate: a.date(),
        endDate: a.date(),
        lastFiredAt: a.datetime(),
        relativeTo: a.enum(["TRIP", "FLIGHT", "HOTEL"]),
        offsetMinutes: a.integer(),
        firedFor: a.string().array(),
        targetKind: a.enum(["PERSON", "GROUP"]),
        personId: a.id(),
        groupJid: a.string(),
        // Next time it fires (one-time: the time). The sweep keeps it up
        // to date; a relative one shows its next trip / flight / hotel.
        scheduledAt: a.datetime().required(),
        status: a.enum(["PENDING", "PAUSED", "EXPIRED", "CANCELLED"]),
        // Free-form label for filtering / display ("medication", "chore",
        // "adhoc", etc.). Not enforced.
        kind: a.string(),
        // Polymorphic link back to whatever entity spawned this reminder
        // (a task, calendar event, or trip). Null for ad-hoc reminders
        // created directly from the reminders page. Same pattern as
        // homeAttachment.parentType / parentId. When the parent is
        // deleted the UI cascades the delete; when a task is marked
        // complete the UI flips status to PAUSED.
        parentType: a.enum(["TASK", "EVENT", "TRIP"]),
        parentId: a.id(),
        createdBy: a.string(),
      })
      .secondaryIndexes((index) => [
        index("status"),
        index("scheduledAt"),
        index("parentId"),
      ])
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ]),

    // ── Agent ────────────────────────────────────────────────────────────
    homeConversation: a
      .model({
        title: a.string(),
        createdBy: a.string(),
        messages: a.hasMany("homeAgentMessage", "conversationId"),
      })
      .authorization((allow) => [allow.group("home-users")]),
    homeAgentMessage: a
      .model({
        conversationId: a.id().required(),
        conversation: a.belongsTo("homeConversation", "conversationId"),
        role: a.enum(["user", "assistant"]),
        content: a.string().required(),
        sender: a.string(),
        actionsTaken: a.json(),
        attachments: a.json(), // [{ type, url, caption }] from agent tools
      })
      // The agent Lambda (IAM) writes the reply of a chat turn it ran in the
      // background (invokeHomeAgent with conversationId).
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")]),
    homeAgentAction: a.customType({
      tool: a.string().required(),
      result: a.json(),
    }),
    // An attachment the agent wants to deliver alongside its text reply.
    // Currently used for photos: type="image", url=CloudFront URL,
    // caption=optional human-readable label.
    homeAgentAttachment: a.customType({
      type: a.string().required(), // "image" for now
      url: a.string().required(),
      caption: a.string(),
    }),
    homeAgentResponse: a.customType({
      message: a.string().required(),
      actionsTaken: a.ref("homeAgentAction").array(),
      attachments: a.ref("homeAgentAttachment").array(),
      // The turn runs in the background (conversationId was given): the
      // reply lands as a homeAgentMessage row in that conversation.
      pending: a.boolean(),
    }),
    invokeHomeAgent: a
      .mutation()
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")])
      .arguments({
        message: a.string().required(),
        history: a.json(),
        sender: a.string(),
        // S3 object keys (under home/agent-uploads/) for images the user
        // attached to this turn. The agent Lambda fetches each one,
        // base64-encodes it, and sends it as an image content block to
        // Claude alongside the text message. Optional.
        imageS3Keys: a.string().array(),
        // Chat context from the WA bot: { channel: "WA_GROUP"|"WA_DM"|"WEB",
        // chatJid: string|null }. Agent tools use this to decide whether to
        // redirect sensitive payloads to DM (group) or respond inline (DM/web).
        chatContext: a.json(),
        // Web / phone chat: run the turn in the background and write the
        // reply into this conversation (AppSync gives up after 30s, a long
        // turn doesn't). Returns at once with pending: true.
        conversationId: a.id(),
      })
      .returns(a.ref("homeAgentResponse"))
      .handler(a.handler.function(homeAgent)),

    // "Read a lab report" on /health and the phone's Health screen: the file
    // is uploaded as an attachment first (home/attachments/…), then the agent
    // Lambda reads it with Claude, saves every value (lib/lab-results.ts) and
    // attaches the report to the results. Returns { saved, lines, … } or { error }.
    readLabReport: a
      .mutation()
      .authorization((allow) => [allow.group("home-users")])
      .arguments({
        personId: a.id().required(),
        s3Key: a.string().required(),
        filename: a.string(),
        contentType: a.string().required(),
        careItemId: a.id(),
        visitId: a.id(),
      })
      .returns(a.json())
      .handler(a.handler.function(homeAgent)),

    // ── Retroactive face match ──────────────────────────────────────────
    // Called from /admin/faces after enrolling a face to a person. The
    // lambda runs SearchFaces against every enrolled face for that person
    // and bulk-updates matching unmatched homePhotoFace rows. Gated on
    // MIN_ENROLLMENTS (5) in the handler to avoid false-positive sweeps
    // from thin training data.
    retroactiveFaceMatchResponse: a.customType({
      status: a.string().required(), // "MATCHED" | "SKIPPED"
      reason: a.string(),
      enrolledCount: a.integer().required(),
      candidateCount: a.integer().required(),
      updatedCount: a.integer().required(),
    }),
    // ── setPersonGroups (admin) ─────────────────────────────────────────
    // Replace a homePerson's Cognito group membership with `groups`.
    // The Lambda diffs against live Cognito state, sends the necessary
    // AdminAddUserToGroup / AdminRemoveUserFromGroup calls, then
    // mirrors the result into homePerson.groups.
    setPersonGroups: a
      .mutation()
      .authorization((allow) => [allow.group("admins")])
      .arguments({
        personId: a.id().required(),
        groups: a.string().required().array().required(),
      })
      .returns(a.ref("homePerson"))
      .handler(a.handler.function(setPersonGroups)),

    // ── invitePerson (admin) ────────────────────────────────────────────
    // Create a Cognito login for a person and email them a temporary
    // password (self sign-up is off). With personId, links that existing
    // row (a contact becoming a member); otherwise creates one from
    // `name`. Then sets `groups` as setPersonGroups would. Same Lambda.
    invitePerson: a
      .mutation()
      .authorization((allow) => [allow.group("admins")])
      .arguments({
        personId: a.id(),
        name: a.string(),
        email: a.email().required(),
        groups: a.string().required().array().required(),
      })
      .returns(a.ref("homePerson"))
      .handler(a.handler.function(setPersonGroups)),

    // ── mergePeople (admin) ─────────────────────────────────────────────
    // Rewrite every personId reference from sourceId → targetId, then
    // delete the source row. See merge-people/handler.ts for the model
    // walk and rewrite semantics.
    mergePeopleResponse: a.customType({
      ok: a.boolean().required(),
      targetId: a.id().required(),
      // Map of "model.field" → number of rows rewritten.
      rewrites: a.json(),
    }),
    mergePeople: a
      .mutation()
      .authorization((allow) => [allow.group("admins")])
      .arguments({
        sourceId: a.id().required(),
        targetId: a.id().required(),
      })
      .returns(a.ref("mergePeopleResponse"))
      .handler(a.handler.function(mergePeople)),

    retroactiveFaceMatch: a
      .mutation()
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ])
      .arguments({
        personId: a.string().required(),
      })
      .returns(a.ref("retroactiveFaceMatchResponse"))
      .handler(a.handler.function(retroactiveFaceMatch)),

    // ── Outfit suggester ────────────────────────────────────────────────
    // Claude picks outfits from one person's wardrobe, using their style
    // notes, the day's weather and calendar, and what they wore lately.
    // Shared logic lives in lib/wardrobe-suggest.ts (Janet uses it too).
    wardrobeTryOnResponse: a.customType({ jobId: a.id(), error: a.string() }),
    requestWardrobeTryOn: a
      .mutation()
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")])
      .arguments({
        personId: a.id().required(),
        itemIds: a.id().array().required(),
        stylingInstructions: a.string(),
        // Render again even when a finished image exists for these exact
        // inputs (the cache would otherwise hand back the same picture).
        regenerate: a.boolean(),
      })
      .returns(a.ref("wardrobeTryOnResponse"))
      .handler(a.handler.function(wardrobeTryOn)),
    wardrobeSuggestion: a.customType({
      title: a.string().required(),
      palette: a.string(),
      occasion: a.string(),
      itemIds: a.id().array(),
      why: a.string(),
      // Wishlist items that would improve it, if any.
      wishlistItemIds: a.id().array(),
    }),
    wardrobeSuggestResponse: a.customType({
      suggestions: a.ref("wardrobeSuggestion").array(),
      // One line on the context used: "72°F high, rain after 3pm; 2 meetings".
      context: a.string(),
      error: a.string(),
    }),
    suggestOutfit: a
      .mutation()
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")])
      .arguments({
        personId: a.id().required(),
        date: a.date(), // default: today in the household timezone
        occasion: a.string(), // "office", "golf", "dinner out"…
        request: a.string(), // free text: "something with the new boots"
        count: a.integer(), // how many options (default 3, max 5)
      })
      .returns(a.ref("wardrobeSuggestResponse"))
      .handler(a.handler.function(wardrobeSuggest)),
    // Trip looks: packing list + outfits for a trip. Same Lambda as
    // suggestOutfit (it switches on the field name); the result is saved
    // on homeWardrobeTripPlan, and planId lets the page poll it if this
    // call times out first.
    wardrobeTripPlanResponse: a.customType({ planId: a.id(), error: a.string() }),
    planTripOutfits: a
      .mutation()
      .authorization((allow) => [allow.group("home-users"), allow.authenticated("identityPool")])
      .arguments({
        tripId: a.id().required(),
        personId: a.id().required(),
        capacity: a.string().required(), // CARRY_ON | CHECKED | PIECES
        maxPieces: a.integer(),
        activities: a.json(), // [{ date?, text }]
        request: a.string(),
        // Tweak the saved plan instead of re-planning; the other inputs
        // then come from the saved plan.
        revision: a.string(),
        // PICKED: build looks only from these pieces and review them.
        mode: a.string(), // SUGGEST (default) | PICKED
        pickedItemIds: a.id().array(),
        pickedCopies: a.json(), // { itemId: copies } for items owned more than once
        perDay: a.boolean(), // default true; false = mix-and-match looks
      })
      .returns(a.ref("wardrobeTripPlanResponse"))
      .handler(a.handler.function(wardrobeSuggest)),

    // ── Operations (lib/ops) ────────────────────────────────────────────
    // One entry point for every op in lib/ops/registry.ts; web and mobile
    // call it through lib/ops-client.ts. Returns { result } or { error }
    // as JSON. See docs/ops-architecture.md.
    runOp: a
      .mutation()
      .authorization((allow) => [allow.group("home-users")])
      .arguments({
        name: a.string().required(),
        input: a.json(),
        via: a.string(), // "web" | "mobile"
      })
      .returns(a.json())
      .handler(a.handler.function(ops)),

    // ── Finance sync (finance-sync Lambda) ──────────────────────────────
    // "Sync now" on the finance pages. Returns the run summary as JSON
    // ({ ok, status, txInserted, … }); the same run the schedule does.
    syncFinance: a
      .mutation()
      .authorization((allow) => [allow.group("home-users")])
      .arguments({ days: a.integer(), accountId: a.id(), dryRun: a.boolean() })
      .returns(a.json())
      .handler(a.handler.function(financeSync)),
    // Market values for assets with a valueProvider (all of them, or one),
    // right now: { results: [{ assetId, name, provider, value, previous,
    // change, error }] }. The scheduled sync does the same monthly.
    refreshAssetValues: a
      .mutation()
      .authorization((allow) => [allow.group("home-users")])
      .arguments({ assetId: a.id() })
      .returns(a.json())
      .handler(a.handler.function(financeSync)),
    // SimpleFIN accounts on the (shared) token, for mapping one to a
    // homeFinanceAccount: id, institution and name only, no balances or
    // activity. A mutation rather than a query so it isn't cached.
    listSimplefinAccounts: a
      .mutation()
      .authorization((allow) => [allow.group("home-users")])
      .returns(a.json())
      .handler(a.handler.function(financeSync)),

    // ── Paycheck / invoice PDFs uploaded from the pages ─────────────────
    // The page uploads the PDF (POST /api/finance/upload-url) and then:
    // parsePaycheckPdf returns an extraction draft for the review form
    // (never saves); ingestInvoicePdf runs the same pipeline as an emailed
    // invoice and returns { invoiceId }. Both return JSON.
    parsePaycheckPdf: a
      .mutation()
      .authorization((allow) => [allow.group("home-users")])
      .arguments({ s3Key: a.string().required() })
      .returns(a.json())
      .handler(a.handler.function(paycheckProcessor)),
    // A lender's amortization / payment-history PDF (upload kind "loan") →
    // its payment rows, for the loan page's import (import_loan_payments).
    parseLoanSchedulePdf: a
      .mutation()
      .authorization((allow) => [allow.group("home-users")])
      .arguments({ s3Key: a.string().required() })
      .returns(a.json())
      .handler(a.handler.function(paycheckProcessor)),
    ingestInvoicePdf: a
      .mutation()
      .authorization((allow) => [allow.group("home-users")])
      .arguments({ s3Key: a.string().required(), filename: a.string() })
      .returns(a.json())
      .handler(a.handler.function(invoiceProcessor)),

    // ── Recurring task occurrence actions ───────────────────────────────
    // Single endpoint for the three recurring-task lifecycle actions —
    // see amplify/functions/task-occurrence-action/handler.ts for the
    // semantics. Web and mobile both call this so completing a
    // recurring task means the same thing on every surface.
    taskOccurrenceActionResponse: a.customType({
      ok: a.boolean().required(),
      occurrenceId: a.id(),
      nextOccurrenceId: a.id(),
      message: a.string(),
    }),
    taskOccurrenceAction: a
      .mutation()
      .authorization((allow) => [
        allow.group("home-users"),
        allow.authenticated("identityPool"),
      ])
      .arguments({
        action: a.string().required(), // "COMPLETE" | "SKIP" | "UNCOMPLETE" | "RESCHEDULE"
        taskId: a.id().required(),
        byPersonId: a.id(),
        reason: a.string(),
        scheduledFor: a.datetime(), // RESCHEDULE: the open occurrence's new date
      })
      .returns(a.ref("taskOccurrenceActionResponse"))
      .handler(a.handler.function(taskOccurrenceAction)),
  })
  .authorization((allow) => [
    allow.resource(homeAgent),
    allow.resource(recurringTasks),
    allow.resource(faceDetector),
    allow.resource(retroactiveFaceMatch),
    allow.resource(hassSync),
    allow.resource(reminderSweep),
    allow.resource(icsSync),
    allow.resource(calendarPush),
    allow.resource(postConfirmUser),
    allow.resource(setPersonGroups),
    allow.resource(mergePeople),
    allow.resource(taskOccurrenceAction),
    allow.resource(wardrobeSuggest),
    allow.resource(wardrobeTryOn),
    allow.resource(ops),
    allow.resource(financeSync),
    allow.resource(paycheckProcessor),
    allow.resource(invoiceProcessor),
  ]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "iam",
  },
});
