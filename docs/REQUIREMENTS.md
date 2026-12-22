# Requirements traceability

| ID | Requirement | Where it lives |
|----|-------------|----------------|
| FR-01 | Create virtual set, room 2-30 m, height 2-6 m | Set builder canvas |
| FR-02 | Drag/move/rotate/duplicate/delete, undo/redo | Canvas + undo history |
| FR-03 | Lighting presets, power/angle/temperature | Lighting simulator |
| FR-04 | Camera body + lens, focal/aperture/ISO/shutter, FOV | Camera simulator |
| FR-05 | Shot list + call sheet PDF | Storyboard / call sheet |
| NFR-01 | Drag response <= 100 ms with 50 objects | Canvas rendering |
| NFR-02 | New user builds a set within 10 minutes | Dashboard + templates |
| NFR-03 | Autosave every 30 s with recovery | api.ts + autosave |
| NFR-04 | Hashed passwords, revocable share links | Roles / share codes |

SDLC: Agile Scrum with Prototyping, six two-week sprints + buffer.
Future scope (labelled in app): 3D preview, AI lighting, studio booking,
simultaneous editing.
