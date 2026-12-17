# Open Play: online check-in (phone page)

The organizer's phone page for Open Play's online check-in: plan each open
play, add players and mark who paid (GCash or cash), from anywhere.

Published from `web/online/` of the Open Play source by
`deploy/publish-online.sh`; change it there, not here.

This page holds no data, no names and no keys. The phone gets the Supabase
project address and its publishable key from the QR code in Open Play
(Settings > Online), and the organizer signs in. The data lives in the
organizer's Supabase project, where only organizers can see or change it.

## Changed here directly (18 Dec 2026)

These were made in this repository, not in `web/online/` of the Open Play
source. Copy them there before the next publish, or they will be lost:

- the 13 table names in `app.js` now use the `dianes_pickleball_` prefix;
- installable as an app: `manifest.webmanifest`, `sw.js` (keeps a copy of
  the page only; Supabase calls are never cached), the icons
  (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`,
  `apple-touch-icon.png`) and their links in `index.html`;
- delete an open play (with its whole list) or a player, for good, after
  typing DELETE in capital letters; an open play running on the laptop
  cannot be deleted.
