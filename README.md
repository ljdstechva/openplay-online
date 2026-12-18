# Open Play: online check-in (phone page)

The organizer's phone page for Open Play's online check-in: plan each open
play, add players and mark who paid (GCash or cash), from anywhere.

Published from `web/online/` of the Open Play source by
`deploy/publish-online.sh`; change it there, not here.

This page holds no data and no names. `project.js` has the address of the
organizer's Supabase project and its publishable key, which is made to be
public: without an organizer's sign-in it shows nothing. The data lives in
that project, where only organizers can see or change it.
