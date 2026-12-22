SOVA POS FULL — 22 DEC 2026

WHAT THIS BUILD INCLUDES
- Cashier and cart with discount, customer/order type/payment details.
- Reads the SAME public.products table as SOVA VIP: id,name,category,price,image,active.
- Product add/edit/hide/restore writes to that same table. Customer website reads active products from it.
- Orders from website and POS use the same public.orders table and website-compatible fields: order_number, customer, phone, address, order_type, method, table_number, notes, items, total, status.
- Orders list, kitchen screen, status updates, thermal-width receipt and kitchen ticket print dialogs.
- Sales summary, offline order queue, auto sync, realtime order refresh.
- Admin-only menu/reports tabs based on auth app_metadata.role = admin or manager.

IMPORTANT SETUP
1. Upload these files to the existing SOVA-POS GitHub repository, replacing old index.html, app.js, styles.css, config.js, sw.js and manifest.webmanifest.
2. Keep the GitHub Pages deployment workflow already working.
3. Supabase Auth users must exist. Set manager role in Supabase Auth user app_metadata.role to admin or manager. Do not put service_role keys in this site.
4. Existing Supabase RLS policies must permit signed-in staff to read products and orders; managers must be allowed to insert/update products; staff must be allowed to insert orders and update order status. This package intentionally does not alter database schema or policies automatically.
5. Printing uses the browser/system print dialog and supports 80mm thermal roll settings. Connect the printer to the device (USB/Bluetooth/Wi-Fi through OS or printer app), choose it in the print dialog, and set paper width to 80mm. Silent automatic printing requires a dedicated kiosk/browser setup and is not enabled by a normal website.

DATA SAFETY
- No table creation, column alteration, or deletion is performed.
- Product editing uses the known products columns id,name,category,price,image,active.
- POS orders follow the known SOVA website order structure. If your actual orders table has additional required columns, Supabase will return a clear error instead of silently changing schema.
- Profit/net margin is not fabricated: true profit reporting requires product cost and expense data, which are not part of the known current schema.
