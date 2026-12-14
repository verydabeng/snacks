/**
 * The only browser JavaScript: a cart kept in memory, a debounced call to /{slug}/quote so the
 * Worker (not the browser) does all pricing, and the checkout submit. Plain ES2017, no build step.
 * Exported as a string and inlined by html.ts to save a request.
 */
export const CLIENT_JS = String.raw`
(function () {
  var data = JSON.parse(document.getElementById("shop-data").textContent);
  var base = "/" + encodeURIComponent(data.slug);
  var max = {};
  data.products.forEach(function (p) { max[p.sku] = p.max; });
  var cart = {};
  var form = document.getElementById("order");
  if (!form) return;
  var summary = document.getElementById("summary");
  var submit = document.getElementById("submit");
  var bar = document.getElementById("bar");
  var timer = null;
  var lastQuote = null;

  function $(sel) { return document.querySelector(sel); }
  function esc(s) { var d = document.createElement("div"); d.textContent = s; return d.innerHTML; }
  function count() { return Object.keys(cart).reduce(function (n, k) { return n + cart[k]; }, 0); }

  function cartBody() {
    var fd = new FormData(form);
    return {
      items: cart,
      addOns: fd.getAll("addOns"),
      discountCode: fd.get("discountCode") || "",
      fulfilment: fd.get("fulfilment") || ""
    };
  }

  function setQty(sku, q) {
    q = Math.max(0, Math.min(q, max[sku] || 0));
    if (q === 0) delete cart[sku]; else cart[sku] = q;
    var out = document.querySelector('[data-qty="' + CSS.escape(sku) + '"]');
    if (out) out.textContent = String(q);
    var dec = document.querySelector('[data-dec="' + CSS.escape(sku) + '"]');
    if (dec) dec.disabled = q === 0;
    var inc = document.querySelector('[data-inc="' + CSS.escape(sku) + '"]');
    if (inc) inc.disabled = q >= (max[sku] || 0);
    scheduleQuote();
  }

  function renderLines(lines, messages, savings) {
    var rows = lines.map(function (l) {
      return '<tr class="' + l.kind + '"><td>' + esc(l.label) + "</td><td>" + esc(l.amount) + "</td></tr>";
    }).join("");
    var extra = (savings ? '<p class="save">' + esc(savings) + "</p>" : "") +
      (messages || []).map(function (m) { return '<p class="msg">' + esc(m) + "</p>"; }).join("");
    return '<table class="lines">' + rows + "</table>" + extra;
  }

  function updateBar() {
    var n = count();
    bar.hidden = n === 0;
    var total = lastQuote ? " · " + lastQuote.total : "";
    document.getElementById("barText").textContent = n + (n === 1 ? " item" : " items") + total;
  }

  function scheduleQuote() {
    clearTimeout(timer);
    updateBar();
    if (count() === 0) {
      lastQuote = null;
      summary.innerHTML = '<p class="v">Tap + on the snacks you want.</p>';
      submit.disabled = true;
      updateBar();
      return;
    }
    timer = setTimeout(quote, 250);
  }

  function quote() {
    fetch(base + "/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cartBody()) })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res.ok) { summary.innerHTML = '<p class="msg">' + esc(res.error || "Couldn't price your order.") + "</p>"; submit.disabled = true; return; }
        lastQuote = res;
        summary.innerHTML = renderLines(res.lines, res.messages, res.savings);
        submit.disabled = false;
        updateBar();
      })
      .catch(function () { summary.innerHTML = '<p class="msg">Network problem, please try again.</p>'; });
  }

  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-inc],[data-dec]");
    if (!t) return;
    var sku = t.getAttribute("data-inc") || t.getAttribute("data-dec");
    setQty(sku, (cart[sku] || 0) + (t.hasAttribute("data-inc") ? 1 : -1));
  });

  function syncAddress() {
    var f = form.querySelector('input[name="fulfilment"]:checked');
    $("#addressWrap").hidden = !(f && f.getAttribute("data-address") === "1");
  }
  form.addEventListener("change", function () { syncAddress(); if (count()) scheduleQuote(); });
  var code = $("#discountCode");
  if (code) code.addEventListener("input", function () { if (count()) scheduleQuote(); });
  syncAddress();

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    document.querySelectorAll("[data-err]").forEach(function (el) { el.textContent = ""; });
    submit.disabled = true;
    submit.textContent = "Sending…";
    var body = cartBody();
    var fd = new FormData(form);
    ["name", "phone", "address", "preferredDate", "notes", "website"].forEach(function (k) { body[k] = fd.get(k) || ""; });
    fetch(base + "/order", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.ok) return showDone(res);
        submit.disabled = false;
        submit.textContent = "Place order";
        var errs = res.errors || {};
        Object.keys(errs).forEach(function (k) {
          var el = document.querySelector('[data-err="' + k + '"]') || document.querySelector('[data-err="form"]');
          el.textContent = errs[k];
        });
        if (res.error) document.querySelector('[data-err="form"]').textContent = res.error;
      })
      .catch(function () {
        submit.disabled = false;
        submit.textContent = "Place order";
        document.querySelector('[data-err="form"]').textContent = "Network problem, please try again.";
      });
  });

  function showDone(res) {
    var wa = res.whatsappUrl ? '<a class="btn wa" href="' + esc(res.whatsappUrl) + '" target="_blank" rel="noopener">Send order on WhatsApp</a>' : "";
    var demo = res.demo ? '<p class="msg">Demo order: nothing was sent to anyone.</p>' : "";
    document.getElementById("main").innerHTML =
      '<section class="box done"><h2>Order received</h2><p>Your order number</p><div class="no">' + esc(res.orderNo) + "</div>" + demo +
      renderLines(res.lines, [], res.savings) +
      "<p>" + esc(res.shopName) + " will confirm your order and arrange payment with you.</p>" + wa + "</section>";
    if (bar) bar.hidden = true;
    window.scrollTo(0, 0);
  }
})();
`;
