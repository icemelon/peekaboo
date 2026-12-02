// Template for js/config.js (which is not in git).
//  - Deployed site: the GitHub Actions workflow writes js/config.js from the
//    repository secrets SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.
//  - Local development: cp js/config.example.js js/config.js and fill it in.
// Never put the service_role / secret key here.
export const SUPABASE_URL = ""; // e.g. "https://abcdefghijkl.supabase.co"
export const SUPABASE_PUBLISHABLE_KEY = ""; // "sb_publishable_…" (or the legacy "anon" key)
