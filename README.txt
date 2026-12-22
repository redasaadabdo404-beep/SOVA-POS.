SOVA POS - patched files

Replace these files in the GitHub repository root:
index.html, styles.css, app.js, config.js, sw.js

Keep your existing manifest.webmanifest and any icons/assets.
Then commit to main and wait for GitHub Pages deployment.

Note: the supplied Supabase Publishable key is intended for browser use. Ensure Supabase RLS policies are configured correctly. This patch does not modify your database schema.
