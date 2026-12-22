# How FilmLab talks to the camera

FilmLab never "develops" a RAW file itself. The camera's own image processor
does it — exactly like Fujifilm X RAW Studio. FilmLab only moves bytes over USB.

## The language: PTP over USB

The camera (Connection Mode **USB RAW CONV./BACKUP RESTORE**) speaks **PTP**
(Picture Transfer Protocol, ISO 15740). Every message is a *container*:

```
[length u32][type u16][code u16][transaction id u32][params or data …]
type: 1 = COMMAND, 2 = DATA, 3 = RESPONSE
```

One operation = COMMAND → (optional DATA, either direction) → RESPONSE (`0x2001` = OK).
Code: `src/camera/ptp/container.ts`, `transport.ts`.

## RAW conversion

| Step | PTP operation | What happens |
|---|---|---|
| 1 | `0x900C` SendObjectInfo (Fuji) | "A RAF file is coming" (format `0xF802`) |
| 2 | `0x900D` SendObject2 (Fuji) | the whole .RAF (25–55 MB) in 512 KB chunks |
| 3 | `0x1015` Get prop `0xD185` | camera returns a 625-byte **conversion profile** with the as-shot settings |
| 4 | `0x1016` Set prop `0xD185` | we send the profile back, with our changes patched in |
| 5 | `0x1016` Set prop `0xD183` | "start converting": 1 = full resolution, 0 = quick preview |
| 6 | `0x1007` GetObjectHandles (poll) | until a result object appears |
| 7 | `0x1009` GetObject | download the full-resolution JPEG |
| 8 | `0x100B` DeleteObject | remove the temp JPEG from the camera |

The profile is an array of int32 fields at the end of the 625 bytes
(e.g. index 8 = film simulation, 16 = highlight ×10). FilmLab only overwrites
the fields you changed, so everything else stays "as shot".
For a re-render with new settings only steps 4–8 are needed (no re-upload).
Code: `src/camera/ptp/session.ts` (`loadRaf`, `reconvert`), `src/camera/profile/d185.ts`.

## Custom slots (C1…Cn)

Plain property reads/writes (`0x1015` / `0x1016`):

- `0xD18C` — **slot selector**: write N to "look at" slot CN (doesn't change its contents)
- `0xD18D` — slot name (PTP string)
- `0xD18E … 0xD1A5` — 24 settings (film sim `D192`, WB `D199`, highlight `D19D`, …)

Reading a slot = select it, then read D18D–D1A5. Writing (Phase 3) = select it,
write the name, write each setting in the order X RAW Studio uses, read back to verify.
`0x1014` GetDevicePropDesc tells us which values the camera allows
(e.g. how many slots exist, which film simulations it has).

Encodings differ between slots and the D185 profile (effects 1/2/3 vs 0/1/2,
grain as one enum, DR as 100/200/400, High-ISO NR uses its own table).
Code: `src/camera/profile/preset-translate.ts`.

## What we learned on the X-T30 III (firmware 1.10)

Found by testing on the real camera — these differ from FilmKit (X100VI) or
are not documented anywhere:

- **Start conversion:** `0xD183 = 1` renders full resolution (6240×4160),
  `0` only a 3120×2080 preview.
- **Profile:** 629 bytes, 30 int32 fields at offset 509. Field order is
  FilmKit's, with these corrections:

  | Index | Meaning |
  |---|---|
  | 3 | image size (7 = L 3:2) |
  | 4 | image quality — NOT exposure |
  | 5 | exposure in 1/1000 EV (+1 EV = 1000, +2/3 EV = 667) |
  | 6 | dynamic range 100/200/400 — never more than the RAW was shot with (else the image turns green) |
  | 7 | D-Range Priority (0 off, 1 auto, 2 weak, 3 strong); while on, highlight/shadow are ignored |
  | 8 | film simulation |
  | 11 | "white balance as shot" flag — must be set to 0, otherwise index 12 is ignored |
  | 12–15 | WB mode, red shift, blue shift, color temperature |
  | 16–20 | highlight ×10, shadow ×10, color ×10, sharpness ×10, noise reduction (own code table) |
  | 25, 27 | Color Chrome FX Blue, clarity ×10 |

- **`GetDevicePropDesc` answers GeneralError** for every property, so allowed
  values and the slot count cannot be read; FilmLab uses a fixed table
  (`src/recipes/recipe.ts`) and assumes 7 slots.
- **Slots:** WB `0x8020` = Auto White Priority, dynamic range `0xFFFF` = Auto,
  highlight/shadow in 0.5 steps (×10 encoding: +2.5 → 25).
- **Speed:** 54 MB RAF upload ≈ 0.5 s, conversion ≈ 0.4 s, polling for the
  result every 250 ms works fine (FilmKit: 1 s).

## How the app keeps things in order

Three rules that are easy to break by accident when you change the code:

- **One render at a time** (`CameraService.render`). A render is two steps:
  upload the RAF, then convert. If another photo's upload slipped in between,
  the camera would develop the wrong photo. That's why renders wait in line.
- **Change records with `dbUpdate`**, not "read, change, write". The camera may
  finish a render while you tap the heart; `dbUpdate` does all three steps in
  one database transaction, so nobody overwrites the other's change.
- **Drafts.** `photo.recipe` = settings of the stored picture, `photo.draft` =
  newer settings the camera hasn't developed yet. The editor continues with the
  draft and develops it as soon as the camera is connected.
