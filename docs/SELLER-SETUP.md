# Sheet Shop: set up your shop (about 10 minutes)

Your shop's products, prices and deals live in your own Google Sheet. Orders from the website land back in the same Sheet. You stay in charge of payment, confirmation and any changes: the website never takes money.

## 1. Make your copy of the template

1. Open the **Snack Shop Template** Sheet and choose **File > Make a copy**. Give it your shop's name.
2. Fill in **Settings** (shop name, WhatsApp number, cut-off date) and **Products**. Hover over a red header to see what goes in that column.
3. Optional deals:
   - **Tiers**: "buy 3 or more, $26 each".
   - **Bundles**: a fixed set (1 tart + 1 love letters for $42) or "any 3 cookies for $48".
   - **Fulfilment**: pickup and delivery fees. You can make delivery free above a certain amount.
   - **AddOns**: extras such as gift wrap.
   - **Discounts**: promo codes, or a discount that applies automatically when the code is left blank.

## 2. Add photos

1. In Google Drive, create a folder, for example **Snack Shop Photos**, and upload one photo per product. Keep each photo under 2 MB. Normal phone photos are fine.
2. Put the folder's name (or its link) in **Settings > images_folder**.
3. In **Products > image**, type each photo's file name exactly, for example `pineapple-tarts.jpg`. You can also paste a full `https://` link to a photo, or a Google Drive share link.
4. **Don't paste pictures into the cells.** The website can't read pictures that sit inside cells.

Your photos stay private in your Drive. Your script sends the website only the photos named in Products, and the website keeps a copy so it only asks once.

## 3. Turn on the script (one time)

1. In your Sheet, open **Extensions > Apps Script**.
2. Delete what's in `Code.gs`, paste in the whole **Code.gs** file you were given, and click **Save**.
3. Click **Deploy > New deployment**. Click the gear icon, choose **Web app**, then set:
   - **Execute as:** Me
   - **Who has access:** Anyone
4. Click **Deploy** and allow access. Google will warn that the app isn't verified. That's expected for your own script: click **Advanced > Go to … (unsafe)**, then **Allow**. The script asks to see your spreadsheets (to read products and add orders) and your Drive (to read your photos folder).
5. Go back to the Sheet and reload it. A **Sheet Shop** menu appears. Choose **Sheet Shop > Show connection details** and send Beng the **Web app URL** and the **Secret**. Send them privately: anyone with the secret could add fake orders.

Beng then gives you your shop link, for example `https://snacks.verydabeng.com/your-shop`.

## 4. Day to day

- New orders appear in **Orders** with Status **New**. The **Status** and **Notes** columns are yours: use New, Paid, Packed, Collected or Cancelled.
- When you set an order to **Cancelled**, its stock goes back on sale automatically.
- If a customer changes their order, edit the **items** cell (for example `PT-L x3, LL-M x1`). Stock is recalculated from it.
- The **Summary** tab shows how many of each product have been ordered.
- After you change prices or products, open your shop link with `/refresh` at the end. Otherwise the shop updates by itself within about 5 minutes.
- If something in the Sheet is wrong (for example a deal points to a sku that doesn't exist), your shop page shows a list of what to fix.
- If you change Code.gs later, use **Deploy > Manage deployments > Edit > Version: New version**. That keeps the same URL.

---

## For Beng: registering a seller

One time on your Mac: `cd sheetshop && npm install && npx wrangler login`.

```bash
npm run register -- auntie-mei "https://script.google.com/macros/s/XXXX/exec" "<secret from the menu>"
```

This checks that the script answers with shop data, then writes `seller:auntie-mei` to the SHOP_KV namespace. If you'd rather do it by hand:

```bash
npx wrangler kv key put --binding SHOP_KV --remote "seller:auntie-mei"   '{"mode":"apps_script","execUrl":"https://script.google.com/macros/s/XXXX/exec","secret":"<secret>"}'
```

To remove a shop, run `npx wrangler kv key delete --binding SHOP_KV --remote "seller:auntie-mei"`.
