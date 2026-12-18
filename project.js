/* Open Play: the Supabase project the phone page and the laptop share.

   With both values here, every phone and laptop signs in with just the
   email and password: nobody types an address or a key. The laptop reads
   this same file (openplay/online.py, built_in_project). Left empty, the
   phone is set up with the laptop's QR code instead.

   Only the PUBLISHABLE key (sb_publishable_..., or an older project's
   "anon public" key): it is made to sit in a public page, and by itself it
   opens nothing, because only a signed-in organizer sees any data
   (online/supabase/001_checkin.sql). Never the secret or service_role key:
   the app and the tests refuse one.

   Keep the { } part plain JSON: the laptop reads it as such. */
window.OpenPlayProject = {
  "url": "https://zwazzsshkvqezipflhfo.supabase.co",
  "key": "sb_publishable_3qnVbn5lPB41Lnv9XHUw-g_bzOfyOIy"
};
