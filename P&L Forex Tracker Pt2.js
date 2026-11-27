/* ================================================================
   Liquid Charts Pro — P&L Card v5 (Final)
   ================================================================
   INSTALL:
   1. Open Liquid Charts Pro → open any chart
   2. Remove the old P&L Card v5 from the chart
   3. Indicators → Advanced → Add UDI
   4. Paste this file into the Code tab
   5. Mode:           UDI + Framework
   6. Trading action: Confirm
   7. Click ADD

   The SHARE button makes a proof card image for Instagram, with a
   breakdown of P&L by instrument since the last Reset.

   The P&L stays through page refreshes, broker stalls, logouts and
   new days. It only clears when you click Reset on the card.

   The starting balance is saved outside the card's HTML, which is a
   sandboxed iframe that can't keep data. It is saved in two places:
   - the platform's own settings storage
   - the browser's IndexedDB
   Each account keeps its own record, and the newest record wins.
================================================================ */

var PNL_SETTINGS_ID = "jcash-pnl-card-v5-stats";
var PNL_DB_NAME     = "jcash-pnl-card-v5-stats";
var PNL_DB_STORE    = "state";
var PNL_LOAD_WAIT   = 15000;   // ms to wait for saved data before starting fresh

// The card's frame is only as big as the card, so the mouse wheel and
// clicks reach the chart everywhere else.
var PNL_FRAME       = {w: 246, h: 400};

class MyIndicator extends UserDefinedIndicator {

    onInit(data) {
        this.$htmlCreated = false;
        this.$currency    = "$";
        this.$lastParams  = {};
        this.$frameRight  = 8;
        this.$frameTop    = 8;
        this.$isMin       = false;
        this.$lastMsg     = null;
        this.$store       = {};     // account key → {o: starting balance, t: saved at, s: since}
        this.$catLoaded   = false;
        this.$idbLoaded   = false;
        this.$catDirty    = false;
        this.$resetWanted = false;
        this.$startedAt   = Date.now();
        this.$histLoaded  = false;

        this._loadSaved();

        var self = this;

        // Closed trades for the instrument breakdown. The platform keeps
        // adding newly closed trades after this first request.
        try {
            Framework.RequestAccountHistory(function() { self.$histLoaded = true; });
        } catch (e) {}

        setInterval(function() { self._tick(); }, 1000);

        return {
            caption:        "P&L Card",
            isOverlay:      true,
            plots:          [],
            settingsFields: [
                {
                    id: "accountName", caption: "Account Name",
                    type: "text", defaultValue: "Profit Stats"
                },
                {
                    id: "accentColor", caption: "Accent Color",
                    type: "color", defaultValue: "#3ddc84"
                }
            ]
        };
    }

    onContextChange(data) {}
    onParameterChange(data) { this.$lastParams = data.parameters; }

    onCalculate(data, output) {
        this.$lastParams = data.parameters;
        if (!this.$htmlCreated) {
            this.$htmlCreated = true;
            this._buildCard();
        }
    }

    onHTMLMessage(msg) {
        if (!msg) return;

        // Reset button clicked on card
        if (msg.action === "resetBalance") {
            this.$resetWanted = true;
            return;
        }

        // Card has loaded: fill it straight away, even if the broker is stalled
        if (msg.action === "ready") {
            if (this.$lastMsg) this.sendHTMLMessage(this.$lastMsg);
            return;
        }

        // Card dragged and dropped: remove the frame, add a new one in the new spot
        if (msg.action === "move") {
            this.$frameRight = Math.max(0, this.$frameRight - (msg.dx || 0));
            this.$frameTop   = Math.max(0, this.$frameTop   + (msg.dy || 0));
            var self = this;
            this.removeHTML();
            clearTimeout(this.$moveTimer);
            this.$moveTimer = setTimeout(function() { self._placeFrame(); }, 150);
            return;
        }

        // Share button clicked on card
        if (msg.action === "proofCard") {
            this._openProofCard();
            return;
        }

        // Remember minimized, so the card stays that way after a move
        if (msg.action === "min") {
            this.$isMin = !!msg.min;
        }
    }

    // ── Saving and loading ───────────────────────────────────

    _loadSaved() {
        var self = this;

        // Platform settings storage
        try {
            Framework.LoadCategorySettings(PNL_SETTINGS_ID, function(settings) {
                self._merge(settings && settings.accounts);
                self.$catLoaded = true;
                self._afterLoad();
            });
            // A reset on another chart reaches this copy too
            Framework.AddMessageHandler(function(Msg) {
                if (Msg.is(FXB.MessageTypes.CATEGORY_SETTINGS_CHANGE)) {
                    var s = Msg.categorySettings || Framework.categorySettings;
                    self._merge(s && s.accounts);
                }
            });
        } catch (e) {
            this.$catLoaded = true;
        }

        // Browser IndexedDB
        this._withDB(function(db) {
            var req = db.transaction(PNL_DB_STORE, "readonly")
                        .objectStore(PNL_DB_STORE).get("accounts");
            req.onsuccess = function() {
                self._merge(req.result);
                db.close();
                self.$idbLoaded = true;
                self._afterLoad();
            };
            req.onerror = function() {
                db.close();
                self.$idbLoaded = true;
                self._afterLoad();
            };
        }, function() {
            self.$idbLoaded = true;
            self._afterLoad();
        });
    }

    _afterLoad() {
        if (this.$catLoaded && this.$catDirty) {
            this.$catDirty = false;
            this._persist();
            return;
        }
        // Both stores have answered: copy the newest records to both
        if (this.$catLoaded && this.$idbLoaded && Object.keys(this.$store).length > 0) {
            this._persist();
        }
    }

    _withDB(onOpen, onFail) {
        try {
            var open = indexedDB.open(PNL_DB_NAME, 1);
            open.onupgradeneeded = function() {
                open.result.createObjectStore(PNL_DB_STORE);
            };
            open.onsuccess = function() { onOpen(open.result); };
            open.onerror   = function() { onFail(); };
            open.onblocked = function() { onFail(); };
        } catch (e) {
            onFail();
        }
    }

    _merge(accounts) {
        if (!accounts) return;
        for (var key in accounts) {
            var rec = accounts[key];
            if (!rec || typeof rec.o !== "number") continue;
            var cur = this.$store[key];
            if (!cur || rec.t > cur.t) this.$store[key] = rec;
        }
    }

    _persist() {
        var accounts = this.$store;

        if (this.$catLoaded) {
            try { Framework.SaveCategorySettings({accounts: accounts}); } catch (e) {}
        } else {
            this.$catDirty = true;   // the platform requires a load before a save
        }

        this._withDB(function(db) {
            try {
                var tx = db.transaction(PNL_DB_STORE, "readwrite");
                tx.objectStore(PNL_DB_STORE).put(accounts, "accounts");
                tx.oncomplete = function() { db.close(); };
                tx.onerror    = function() { db.close(); };
            } catch (e) {
                db.close();
            }
        }, function() {});
    }

    // ── Main loop ────────────────────────────────────────────

    _tick() {
        if (!this.$htmlCreated) return;

        var acct;
        try { acct = Framework.Account; } catch (e) { return; }
        if (!acct || acct.accountId === undefined || acct.accountId === null) return;

        var balance  = acct.balance    || 0;
        var floating = acct.floatingPL || 0;

        // Broker stalled or still connecting: leave the card as it is
        if (!(balance > 0)) return;

        var currency = acct.currencySymbol || acct.depositCurrency || this.$currency || "$";
        this.$currency = currency;

        var features = acct.features || {};
        var key = (features.platformInstance || "") + ":" + acct.accountId;
        var now = Date.now();

        if (this.$resetWanted) {
            this.$resetWanted = false;
            this.$store[key] = {o: balance + floating, t: now, s: now, b: this._openNets()};
            this._persist();
        }

        var rec = this.$store[key];
        if (!rec) {
            // Never start fresh until saved data has had the chance to arrive
            var settled = this.$catLoaded && this.$idbLoaded;
            if (!settled && now - this.$startedAt < PNL_LOAD_WAIT) return;

            // t:0 means saved data that arrives late still takes priority
            rec = {o: balance + floating, t: settled ? now : 0, s: now, b: this._openNets()};
            this.$store[key] = rec;
            this._persist();
        }

        // Balance doesn't include open trades, so the P&L is equity
        // (balance + floating) compared with equity at the last Reset
        var total    = (balance + floating) - rec.o;
        var p        = this.$lastParams || {};
        this.$rec    = rec;

        this.$proof = {
            total:    this._pnl(total, currency),
            totalRaw: total,
            balance:  currency + this._num(balance),
            pct:      rec.o > 0 ? total / rec.o * 100 : null,
            since:    rec.s
        };

        this.$lastMsg = {
            acctName:    p.accountName || "Profit Stats",
            accent:      p.accentColor || "#3ddc84",
            balance:     currency + this._num(balance),
            floating:    this._pnl(floating, currency),
            floatingRaw: floating,
            total:       this._pnl(total, currency),
            totalRaw:    total,
            since:       rec.s
        };
        this.sendHTMLMessage(this.$lastMsg);
    }

    // ── Proof card ───────────────────────────────────────────

    // Net P&L of each open trade right now, by order ID
    _openNets() {
        var b = {};
        try {
            Framework.Orders.forEach(function(id, o) {
                if (o && FXB.OrderTypes.IsMarket(o.orderType)) {
                    b[id] = (o.profit || 0) + (o.swap || 0) + (o.commission || 0);
                }
            });
        } catch (e) {}
        return b;
    }

    // P&L by instrument since the last Reset: trades closed since then plus
    // open trades, less what each trade already showed at the Reset.
    // Anything left over (deposits, withdrawals, adjustments) becomes "Other"
    // so the rows always add up to the total.
    _breakdown(rec, total, currency) {
        if (!rec || !this.$histLoaded) return null;
        var base = rec.b || {}, since = rec.s, by = {}, self = this;

        function add(id, o, isOpen) {
            if (!o || FXB.OrderTypes.IsCredit(o.orderType) || !FXB.OrderTypes.IsMarket(o.orderType)) return;
            if (!isOpen && !(o.closeTime >= since)) return;
            var net = (o.profit || 0) + (o.swap || 0) + (o.commission || 0);
            if (base[id] !== undefined) net -= base[id];
            var name = String(o.instrumentId);
            try {
                var ins = Framework.Instruments.get(o.instrumentId);
                if (ins && ins.caption) name = ins.caption;
            } catch (e) {}
            by[name] = (by[name] || 0) + net;
        }
        try {
            Framework.TradeHistory.forEach(function(id, o) { add(id, o, false); });
            Framework.Orders.forEach(function(id, o) { add(id, o, true); });
        } catch (e) { return null; }

        var rows = Object.keys(by).map(function(n) { return {n: n, v: by[n]}; });
        if (!rows.length) return null;
        rows.sort(function(a, b) { return Math.abs(b.v) - Math.abs(a.v); });

        var sum = rows.reduce(function(a, r) { return a + r.v; }, 0);
        var other = total - sum;
        var hasOther = Math.abs(other) >= 0.05;
        var max = hasOther ? 3 : 4;
        if (rows.length > max) {
            var rest = rows.splice(max - 1);
            rows.push({n: "+" + rest.length + " more", v: rest.reduce(function(a, r) { return a + r.v; }, 0)});
        }
        if (hasOther) rows.push({n: "Other", v: other});

        return rows.map(function(r) {
            return {n: r.n, v: self._pnl(r.v, currency), raw: r.v};
        });
    }

    _openProofCard() {
        if (!this.$proof) return;
        this.$proof.legs = this._breakdown(this.$rec, this.$proof.totalRaw, this.$currency);
        var data = JSON.stringify(this.$proof).replace(/</g, "\\u003c");
        var html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700;800;900&display=swap" rel="stylesheet">
<style>
* { box-sizing:border-box; margin:0; padding:0; }
html, body { height:100%; background:#050b1c; font-family:'Inter',Arial,sans-serif; color:#fff; }
body { display:flex; flex-direction:column; align-items:center; gap:10px; padding:12px; overflow:hidden; }
#img { flex:1; min-height:0; max-width:100%; object-fit:contain; border-radius:10px; display:block; }
#save, #backup {
  display:block; width:100%; max-width:380px; padding:12px; border-radius:10px;
  background:#3ddc84; color:#07122b; font-size:14px; font-weight:800; text-align:center;
  text-decoration:none; cursor:pointer;
}
#backup { background:transparent; color:#3ddc84; border:1px solid rgba(61,220,132,0.5); padding:9px; font-size:12px; font-weight:700; }
#save[disabled], #backup[disabled] { opacity:0.5; cursor:default; }
#hint { font-size:11px; color:rgba(255,255,255,0.55); text-align:center; }
</style></head>
<body>
<img id="img" alt="Proof card">
<button id="save" style="border:0;font-family:inherit">Download image</button>
<button id="backup" style="font-family:inherit">Backup download</button>
<div id="hint">If the image won't open, use Backup download. It saves a small file. Open it and your PNG saves automatically.</div>
<canvas id="c" width="1080" height="1350" style="display:none"></canvas>
<script>
var D = ${data};
var NAVY_TOP = '#0d2150', NAVY_BOTTOM = '#050b1c', GREEN = '#3ddc84', RED = '#ff5a5a';
var FONT = "Inter, Arial, sans-serif";
var c = document.getElementById('c'), x = c.getContext('2d');
var MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function today() {
  var d = new Date();
  var days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  return days[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
}
function font(weight, size) { x.font = weight + ' ' + size + 'px ' + FONT; }
function spaced(text, sp) { try { x.letterSpacing = sp + 'px'; } catch (e) {} return text; }
function round(rx, ry, w, h, r) {
  x.beginPath(); x.moveTo(rx + r, ry); x.arcTo(rx + w, ry, rx + w, ry + h, r);
  x.arcTo(rx + w, ry + h, rx, ry + h, r); x.arcTo(rx, ry + h, rx, ry, r);
  x.arcTo(rx, ry, rx + w, ry, r); x.closePath();
}
function draw() {
  var win = D.totalRaw >= 0, col = D.totalRaw > 0 ? GREEN : D.totalRaw < 0 ? RED : '#ffffff';
  var g = x.createLinearGradient(0, 0, 1080, 1350);
  g.addColorStop(0, NAVY_TOP); g.addColorStop(1, NAVY_BOTTOM);
  x.fillStyle = g; x.fillRect(0, 0, 1080, 1350);

  // Glow behind the number
  var gy = D.legs && D.legs.length ? 430 + (4 - D.legs.length) * 29 : 635;
  var r = x.createRadialGradient(540, gy, 40, 540, gy, 620);
  r.addColorStop(0, D.totalRaw < 0 ? 'rgba(255,90,90,0.16)' : 'rgba(61,220,132,0.17)');
  r.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = r; x.fillRect(0, 0, 1080, 1350);

  // Fine diagonal lines
  x.save(); x.strokeStyle = 'rgba(255,255,255,0.025)'; x.lineWidth = 2;
  for (var i = -1350; i < 1080; i += 54) { x.beginPath(); x.moveTo(i, 1350); x.lineTo(i + 1350, 0); x.stroke(); }
  x.restore();

  // Lime rule along the top
  x.fillStyle = GREEN; x.fillRect(0, 0, 1080, 10);

  // Title
  x.textBaseline = 'alphabetic'; x.textAlign = 'left'; x.fillStyle = '#ffffff';
  font(800, 40); x.fillText(spaced('P&L CARD', 6), 80, 124);
  spaced('', 0);

  var legs = D.legs || [];
  var n = legs.length;
  var off = n ? (4 - n) * 29 : 0;
  var labY = n ? 280 + off : 470, numY = n ? 450 + off : 665, numMax = n ? 170 : 190, pillY = n ? 495 + off : 725;

  // Label
  x.textAlign = 'center'; x.fillStyle = 'rgba(255,255,255,0.62)';
  font(700, 34); x.fillText(spaced(D.totalRaw > 0 ? 'TOTAL PROFIT' : D.totalRaw < 0 ? 'TOTAL LOSS' : 'TOTAL P&L', 8), 540, labY);
  spaced('', 0);

  // The number, sized to fit
  var size = numMax; font(900, size);
  while (x.measureText(D.total).width > 920 && size > 60) { size -= 4; font(900, size); }
  x.fillStyle = col; spaced('', -3);
  x.fillText(D.total, 540, numY - (numMax - size) * 0.3);
  spaced('', 0);

  // Percent
  if (D.pct !== null) {
    var pct = (D.pct > 0 ? '+' : '') + D.pct.toFixed(2) + '%';
    font(800, 46);
    var pw = x.measureText(pct).width + 72;
    round(540 - pw / 2, pillY, pw, 84, 42);
    x.fillStyle = D.totalRaw < 0 ? 'rgba(255,90,90,0.14)' : 'rgba(61,220,132,0.14)'; x.fill();
    x.fillStyle = col; x.textAlign = 'center'; x.fillText(pct, 540, pillY + 59);
  }

  function hline(y) {
    x.strokeStyle = 'rgba(255,255,255,0.14)'; x.lineWidth = 2;
    x.beginPath(); x.moveTo(80, y); x.lineTo(1000, y); x.stroke();
  }
  function row(y, k, v) {
    x.textAlign = 'left'; x.fillStyle = 'rgba(255,255,255,0.5)'; font(600, 30); x.fillText(k, 80, y);
    x.textAlign = 'right'; x.fillStyle = '#ffffff'; font(700, 32); x.fillText(v, 1000, y);
  }
  function balanceRow(y) {
    x.textAlign = 'left'; x.fillStyle = 'rgba(255,255,255,0.5)'; font(600, 30); x.fillText('Balance', 80, y);
    x.textAlign = 'right'; x.fillStyle = '#ffffff'; font(800, 48); x.fillText(D.balance, 1000, y + 4);
  }
  function fit(t, w) {
    if (x.measureText(t).width <= w) return t;
    while (t.length > 1 && x.measureText(t + '…').width > w) t = t.slice(0, -1);
    return t + '…';
  }

  if (n) {
    // Breakdown by instrument
    var boxY = 615 + off, boxH = 150 + 58 * (n - 1);
    round(80, boxY, 920, boxH, 24);
    x.fillStyle = 'rgba(255,255,255,0.04)'; x.fill();
    x.strokeStyle = 'rgba(255,255,255,0.08)'; x.lineWidth = 2; x.stroke();
    x.textAlign = 'left'; x.fillStyle = 'rgba(255,255,255,0.45)'; font(700, 22); spaced('', 4);
    x.fillText('BY INSTRUMENT', 120, boxY + 53);
    spaced('', 0);
    legs.forEach(function(l, k) {
      var y = boxY + 120 + k * 58;
      var dim = l.n === 'Other' || l.n.charAt(0) === '+';
      font(800, 34); x.textAlign = 'right';
      x.fillStyle = l.raw > 0 ? GREEN : l.raw < 0 ? RED : '#ffffff';
      x.fillText(l.v, 960, y);
      var vw = x.measureText(l.v).width;
      font(700, 34); x.textAlign = 'left'; x.fillStyle = dim ? 'rgba(255,255,255,0.55)' : '#ffffff';
      x.fillText(fit(l.n, 840 - vw - 40), 120, y);
    });

    hline(975); row(1035, 'Date', today());
    hline(1080); balanceRow(1150);
    hline(1195);
  } else {
    // No trades to break down: the original layout
    hline(925); row(993, 'Date', today());
    hline(1045); balanceRow(1118);
    hline(1165);
  }

  // Footer
  x.textAlign = 'center'; x.fillStyle = 'rgba(255,255,255,0.42)'; font(500, 22);
  x.fillText('Trading involves risk of loss. Past results do not guarantee future results.', 540, 1255);

  var url = c.toDataURL('image/png');
  document.getElementById('img').src = url;
  var d = new Date();
  var base = 'proof-card-' + d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  var b64 = url.split(',')[1];
  // This pop-up can't download by itself, so the indicator does it through the platform
  document.getElementById('save').onclick = function() {
    window.parent.postMessage({action: 'downloadPng', name: base + '.png', b64: b64}, '*');
  };
  document.getElementById('backup').onclick = function() {
    window.parent.postMessage({action: 'downloadPage', name: base + '.html', b64: b64, png: base + '.png'}, '*');
  };
}
window.addEventListener('message', function(e) {
  if (typeof e.data === 'string') document.getElementById('hint').textContent = e.data;
});
// Wait for the font, but never hold up the image for long
var waited = false;
function go() { if (!waited) { waited = true; draw(); } }
try {
  Promise.all([document.fonts.load('900 190px Inter'), document.fonts.load('800 42px Inter'), document.fonts.load('600 30px Inter')]).then(go, go);
} catch (e) { go(); }
setTimeout(go, 2500);
</script>
</body></html>`;

        var self = this;
        try {
            Framework.CreateHtmlDialog({
                title:        "Proof Card",
                html:         html,
                noStandardCss: true,
                windowWidth:  "480px",
                windowHeight: "760px"
            }, function(Msg) {
                if (Msg && Msg.update) self._proofDownload(Msg.update, Msg.widgetId);
            });
        } catch (e) {
            this.createToast({title: "Proof card", text: "Couldn't open the proof card on this chart."});
        }
    }

    _proofDownload(req, dialogId) {
        if (!req || !req.b64) return;
        var note = "";
        try {
            if (req.action === "downloadPng") {
                // Image as base64 text, marked so the platform can turn it back into a picture
                Framework.CreateDownload({fileName: req.name, mimeType: "image/png;base64", data: req.b64});
                note = "Sent to your downloads. If the image won't open, use Backup download.";
            } else if (req.action === "downloadPage") {
                // Plain text page holding the image, which saves it when opened
                var src = "data:image/png;base64," + req.b64;
                Framework.CreateDownload({
                    fileName: req.name,
                    mimeType: "text/html",
                    data: "<!DOCTYPE html><html><head><meta charset='utf-8'><title>Proof Card</title></head>" +
                          "<body style='margin:0;background:#050b1c;text-align:center'>" +
                          "<a id='a' href='" + src + "' download='" + req.png + "'>" +
                          "<img src='" + src + "' style='max-height:100vh;max-width:100%'></a>" +
                          "<script>document.getElementById('a').click();</" + "script></body></html>"
                });
                note = "Sent to your downloads. Open that file and your PNG saves automatically.";
            }
        } catch (e) {
            note = "This platform blocked the download. Use Win+Shift+S to snip the image for now.";
        }
        try { if (note) Framework.SendHtmlDialogUpdate(dialogId, note); } catch (e) {}
    }

    _buildCard() {
        this.$html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  width: 100%; height: 100%;
  background: transparent;
  overflow: hidden;
  font-family: 'Inter', sans-serif;
}
#card {
  position: absolute;
  top: 6px; right: 6px;
  width: 234px;
  background: #12151e;
  border: 1px solid rgba(255,255,255,0.08);
  border-radius: 16px;
  overflow: hidden;
  box-shadow: 0 2px 6px rgba(0,0,0,0.6);
  user-select: none;
}
#card.mini { border-radius: 28px; width: 190px; }
#card.moving { opacity: 0.55; }
.abar { height: 3px; width: 100%; background: #3ddc84; }
#dbar {
  height: 26px;
  display: flex; align-items: center; justify-content: space-between;
  padding: 0 12px;
  cursor: grab;
  background: rgba(255,255,255,0.025);
}
#dbar:active { cursor: grabbing; }
.dots { display: flex; gap: 3px; }
.dot  { width: 3px; height: 3px; border-radius: 50%; background: rgba(255,255,255,0.12); }
.mbtn {
  background: transparent; border: none;
  color: rgba(255,255,255,0.35); font-size: 14px;
  cursor: pointer; padding: 0 2px; line-height: 1; font-family: inherit;
}
.mbtn:hover { color: rgba(255,255,255,0.7); }
.share-btn {
  color: #3ddc84; font-size: 9px; font-weight: 700; letter-spacing: 0.8px;
  background: rgba(255,255,255,0.06); border-radius: 5px;
  padding: 3px 7px; margin-right: 6px;
}
.share-btn:hover { color: #3ddc84; background: rgba(255,255,255,0.12); }
#minibar {
  display: none; padding: 9px 14px;
  align-items: center; justify-content: space-between;
}
.mini-val { font-size: 16px; font-weight: 800; }
.mini-val.pos { color: #3ddc84; }
.mini-val.neg { color: #ff5252; }
.mini-val.neu { color: rgba(255,255,255,0.5); }
#cnt { padding: 12px 14px 0; display: flex; flex-direction: column; gap: 9px; }
.toprow { display: flex; align-items: center; justify-content: space-between; }
.aname-wrap { display: flex; align-items: center; gap: 7px; min-width: 0; }
.aname  { font-size: 10px; font-weight: 700; letter-spacing: 0.6px; text-transform: uppercase; color: rgba(255,255,255,0.4); min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-right: 8px; }
.pdot {
  width: 7px; height: 7px; border-radius: 50%;
  background: #3ddc84; box-shadow: 0 0 5px #3ddc84;
  animation: pulse 2s infinite;
}
@keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.2} }
.blk {
  background: rgba(255,255,255,0.04);
  border: 1px solid rgba(255,255,255,0.05);
  border-radius: 10px; padding: 11px 13px;
}
.blk-lbl {
  font-size: 9px; font-weight: 700;
  letter-spacing: 1.4px; text-transform: uppercase;
  color: rgba(255,255,255,0.25); margin-bottom: 5px;
}
.bal-val { font-size: 20px; font-weight: 800; color: #fff; letter-spacing: -0.3px; }
.pnl-val { font-size: 28px; font-weight: 900; letter-spacing: -1px; line-height: 1; }
.pnl-val.pos { color: #3ddc84; }
.pnl-val.neg { color: #ff5252; }
.pnl-val.neu { color: rgba(255,255,255,0.4); }
.since-txt { font-size: 10px; color: rgba(255,255,255,0.25); margin-top: 6px; }
.flt-val { font-size: 22px; font-weight: 800; letter-spacing: -0.8px; line-height: 1; }
.flt-val.pos { color: #3ddc84; }
.flt-val.neg { color: #ff5252; }
.flt-val.neu { color: rgba(255,255,255,0.4); }

/* Footer — date + reset bar */
.card-footer { margin-top: 6px; }
.date-row {
  padding: 8px 14px 5px;
  text-align: center;
  border-top: 1px solid rgba(255,255,255,0.06);
}
.date-txt {
  font-size: 11px; font-weight: 600;
  color: rgba(255,255,255,0.25);
}
.reset-bar {
  padding: 8px 14px 11px;
  display: flex; align-items: center; justify-content: center; gap: 5px;
  cursor: pointer;
  border-top: 1px solid rgba(255,255,255,0.04);
  border-radius: 0 0 16px 16px;
  transition: background 0.2s;
}
.reset-bar:hover { background: rgba(255,255,255,0.04); }
.reset-icon { font-size: 10px; color: rgba(255,255,255,0.2); }
.reset-txt  {
  font-size: 9px; font-weight: 600;
  letter-spacing: 1.4px; text-transform: uppercase;
  color: rgba(255,255,255,0.2);
}
</style>
</head>
<body>

<div id="card">
  <div class="abar" id="abar"></div>

  <div id="dbar">
    <div class="dots">
      <div class="dot"></div><div class="dot"></div>
      <div class="dot"></div><div class="dot"></div>
    </div>
    <div style="display:flex;align-items:center">
      <button class="mbtn share-btn" onclick="doShare()" id="share-btn">SHARE</button>
      <button class="mbtn" id="mbtn" onclick="toggleMin()">—</button>
    </div>
  </div>

  <div id="minibar">
    <div style="display:flex;align-items:center;gap:7px">
      <span class="pdot" id="mdot"></span>
      <span class="mini-val neu" id="mini-v">$0.00</span>
    </div>
    <button class="mbtn" onclick="toggleMin()">＋</button>
  </div>

  <div id="cnt">
    <div class="toprow">
      <div class="aname-wrap">
        <span class="pdot" id="bdot"></span>
        <span class="aname" id="aname">PROFIT STATS</span>
      </div>
    </div>

    <div class="blk">
      <div class="blk-lbl">Balance</div>
      <div class="bal-val" id="bal">$0.00</div>
    </div>

    <div class="blk">
      <div class="blk-lbl">Total P&amp;L</div>
      <div class="pnl-val neu" id="pnl">$0.00</div>
      <div class="since-txt" id="since">Loading...</div>
    </div>

    <div class="blk">
      <div class="blk-lbl">Floating P&amp;L</div>
      <div class="flt-val neu" id="flt">$0.00</div>
    </div>

    <div class="card-footer">
      <div class="date-row">
        <span class="date-txt" id="card-date"></span>
      </div>
      <div class="reset-bar" onclick="doReset()">
        <span class="reset-icon">↺</span>
        <span class="reset-txt">Reset P&amp;L</span>
      </div>
    </div>

  </div>
</div>

<script>
var card  = document.getElementById('card');
var isMin = __PNL_MIN__;

// ── Date ──────────────────────────────────────────────────
function updateDate() {
  var now=new Date();
  var days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  var months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  var el=document.getElementById('card-date');
  if (el) el.textContent=days[now.getDay()]+', '+months[now.getMonth()]+' '+now.getDate()+' '+now.getFullYear();
}
updateDate();
setInterval(updateDate, 60000);

// ── Share ─────────────────────────────────────────────────
function doShare() {
  window.parent.postMessage({action:'proofCard'}, '*');
}

// ── Reset ─────────────────────────────────────────────────
function doReset() {
  var p=document.getElementById('pnl'); if(p){p.textContent='$0.00'; p.className='pnl-val neu';}
  var f=document.getElementById('flt'); if(f){f.textContent='$0.00'; f.className='flt-val neu';}
  var mv=document.getElementById('mini-v'); if(mv){mv.textContent='$0.00'; mv.className='mini-val neu';}
  window.parent.postMessage({action:'resetBalance'}, '*');
}

// ── Minimize ──────────────────────────────────────────────
function applyMin() {
  document.getElementById('cnt').style.display     = isMin ? 'none' : 'flex';
  document.getElementById('minibar').style.display = isMin ? 'flex' : 'none';
  document.getElementById('mbtn').textContent      = isMin ? '＋' : '—';
  card.className = isMin ? 'mini' : '';
}
applyMin();
function toggleMin() {
  isMin = !isMin;
  applyMin();
  window.parent.postMessage({action:'min', min:isMin}, '*');
}

// ── Drag ──────────────────────────────────────────────────
// The card moves to where you let go. Pointer capture keeps the
// positions coming even when the pointer is outside the frame.
var dragging=false, dragPointer=null, startX, startY, lastX, lastY;
function onHandleDown(e) {
  if (e.target.tagName==='BUTTON') return;
  dragging=true; dragPointer=e.pointerId;
  startX=lastX=e.screenX; startY=lastY=e.screenY;
  try { e.currentTarget.setPointerCapture(e.pointerId); } catch(err) {}
  card.classList.add('moving');
  e.preventDefault();
}
function onHandleMove(e) {
  if (!dragging || e.pointerId!==dragPointer) return;
  lastX=e.screenX; lastY=e.screenY;
}
function dragEnd(e) {
  if (!dragging) return;
  if (e && e.screenX!==undefined && e.type==='pointerup') { lastX=e.screenX; lastY=e.screenY; }
  dragging=false; dragPointer=null;
  card.classList.remove('moving');
  var dx=lastX-startX, dy=lastY-startY;
  if (Math.abs(dx)>3 || Math.abs(dy)>3) {
    window.parent.postMessage({action:'move', dx:dx, dy:dy}, '*');
  }
}
['dbar','minibar'].forEach(function(id) {
  var h=document.getElementById(id);
  h.style.touchAction='none';
  h.addEventListener('pointerdown', onHandleDown);
  h.addEventListener('pointermove', onHandleMove);
  h.addEventListener('pointerup', dragEnd);
  h.addEventListener('pointercancel', dragEnd);
});
document.addEventListener('pointerup', dragEnd);
window.addEventListener('blur', dragEnd);

// ── Helpers ───────────────────────────────────────────────
function cls(v) { return v>0?'pos':v<0?'neg':'neu'; }
function sinceText(ms) {
  var months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  var d=new Date(ms), h=d.getHours(), ap=h>=12?'PM':'AM', m=d.getMinutes();
  h=h%12||12;
  return 'Since '+months[d.getMonth()]+' '+d.getDate()+', '+h+':'+(m<10?'0':'')+m+' '+ap;
}
function hexRgb(h) {
  h=h.replace('#','');
  if(h.length===3) h=h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
  return parseInt(h.slice(0,2),16)+','+parseInt(h.slice(2,4),16)+','+parseInt(h.slice(4,6),16);
}

// ── Messages ──────────────────────────────────────────────
window.addEventListener('message', function(e) {
  var d=e.data; if(!d) return;

  if (d.accent) {
    document.getElementById('abar').style.background=d.accent;
  }
  if (d.since) document.getElementById('since').textContent=sinceText(d.since);
  if (d.acctName) document.getElementById('aname').textContent=d.acctName.toUpperCase();
  if (d.balance)  document.getElementById('bal').textContent=d.balance;
  if (d.total!==undefined) {
    var p=document.getElementById('pnl'); p.textContent=d.total; p.className='pnl-val '+cls(d.totalRaw||0);
    var mv=document.getElementById('mini-v'); mv.textContent=d.total; mv.className='mini-val '+cls(d.totalRaw||0);
  }
  if (d.floating!==undefined) {
    var f=document.getElementById('flt'); f.textContent=d.floating; f.className='flt-val '+cls(d.floatingRaw||0);
  }
});

window.parent.postMessage({action:'ready'}, '*');
</script>
</body>
</html>`;

        this._placeFrame();
    }

    _placeFrame() {
        this.createHTML({
            foreground: true,
            style: {
                width:  PNL_FRAME.w + "px",
                height: PNL_FRAME.h + "px",
                right:  this.$frameRight + "px",
                top:    this.$frameTop + "px"
            },
            html: this.$html.replace("__PNL_MIN__", this.$isMin ? "true" : "false")
        });
    }

    _num(v) {
        return (parseFloat(v)||0).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
    }
    _pnl(v, cur) {
        var n=parseFloat(v)||0;
        var a=Math.abs(n).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
        if(n>0) return "+"+(cur||"$")+a;
        if(n<0) return "-"+(cur||"$")+a;
        return (cur||"$")+"0.00";
    }
}
