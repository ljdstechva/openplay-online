# Open Play: online check-in (phone page)

The organizer's phone page for Open Play's online check-in: plan each open
play, add players and mark who paid (GCash or cash), from anywhere.

Published from `web/online/` of the Open Play source by
`deploy/publish-online.sh`; change it there, not here.

This page holds no data, no names and no keys. The phone gets the Supabase
project address and its publishable key from the QR code in Open Play
(Settings > Online), and the organizer signs in. The data lives in the
organizer's Supabase project, where only organizers can see or change it.
