/* ================================================================
   Liquid Charts Pro — Floating P&L Card
   ================================================================
   INSTALL:
   1. Open Liquid Charts Pro → open any chart
   2. Remove the old P&L Card from the chart
   3. Indicators → Advanced → Add UDI
   4. Paste this file into the Code tab
   5. Mode:           UDI + Framework
   6. Trading action: Confirm
   7. Click ADD

   Shows a floating card with:
   - Total P&L (big number, green or red)
   - Realised P&L (closed trades)
   - Floating P&L (open trades right now)
   - Account balance
   - Minimize button to collapse to just the number
   - Share button that makes a proof card image for Instagram,
     with a breakdown of P&L by instrument since the last Reset

   The P&L stays through page refreshes, broker stalls, logouts and
   new days. It only clears when you click Reset on the card.

   The starting balance is saved outside the card's HTML, which is a
   sandboxed iframe that can't keep data. It is saved in two places:
   - the platform's own settings storage
   - the browser's IndexedDB
   Each account keeps its own record, and the newest record wins.
================================================================ */

var PNL_SETTINGS_ID = "jcash-pnl-card-v3";
var PNL_DB_NAME     = "jcash-pnl-card";
var PNL_DB_STORE    = "state";
var PNL_LOAD_WAIT   = 15000;   // ms to wait for saved data before starting fresh

class MyIndicator extends UserDefinedIndicator {

    onInit(data) {
        this.$htmlCreated = false;
        this.$currency    = "$";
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
            settingsFields: []
        };
    }

    onContextChange(data) {}

    onParameterChange(data) {
        var p = data.parameters;
        if (p.resetPnL === true || p.resetPnL === "true" || p.resetPnL === 1) {
            this.$resetWanted = true;
        }
    }

    onHTMLMessage(msg) {
        if (msg && msg.action === "resetBalance") {
            this.$resetWanted = true;
        }
        if (msg && msg.action === "proofCard") {
            this._openProofCard();
        }
    }

    onCalculate(data, output) {
        if (!this.$htmlCreated) {
            this.$htmlCreated = true;
            this._buildCard();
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
            this.$store[key] = {o: balance + floating, f: floating, t: now, s: now, b: this._openNets()};
            this._persist();
        }

        var rec = this.$store[key];
        if (!rec) {
            // Never start fresh until saved data has had the chance to arrive
            var settled = this.$catLoaded && this.$idbLoaded;
            if (!settled && now - this.$startedAt < PNL_LOAD_WAIT) return;

            // t:0 means saved data that arrives late still takes priority
            rec = {o: balance + floating, f: floating, t: settled ? now : 0, s: now, b: this._openNets()};
            this.$store[key] = rec;
            this._persist();
        }

        // Balance doesn't include open trades. Everything is measured from
        // the last Reset: o = equity then, f = open-trade P&L then.
        var fAtReset = rec.f || 0;
        var total    = (balance + floating) - rec.o;
        var realised = balance - (rec.o - fAtReset);
        var floatChg = floating - fAtReset;
        this.$rec    = rec;

        this.$proof = {
            total:    this._pnl(total, currency),
            totalRaw: total,
            balance:  currency + this._num(balance),
            pct:      rec.o > 0 ? total / rec.o * 100 : null,
            since:    rec.s
        };

        this.sendHTMLMessage({
            balance:     currency + this._num(balance),
            realised:    this._pnl(realised, currency),
            floating:    this._pnl(floatChg, currency),
            total:       this._pnl(total, currency),
            totalRaw:    total,
            realisedRaw: realised,
            floatingRaw: floatChg,
            since:       rec.s,
            loading:     false
        });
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
        var html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&display=swap" rel="stylesheet">
<style>
* { box-sizing:border-box; margin:0; padding:0; }
body {
  font-family: 'Inter', -apple-system, sans-serif;
  background: transparent;
  overflow: hidden;
  padding: 0;
}
#card {
  background: linear-gradient(160deg, rgba(15,17,26,0.97) 0%, rgba(20,24,38,0.97) 100%);
  border: 1px solid rgba(255,255,255,0.08);
  border-radius: 18px;
  padding: 18px 20px 14px;
  width: 220px;
  box-shadow: 0 8px 32px rgba(0,0,0,0.45);
  transition: all 0.3s ease;
}
#card.mini {
  padding: 10px 16px;
  width: 140px;
  border-radius: 30px;
}
.header {
  display: flex; align-items: center; justify-content: space-between;
  margin-bottom: 4px;
}
.header-left { display: flex; align-items: center; gap: 6px; }
.dot {
  width: 7px; height: 7px; border-radius: 50%;
  background: #44ee44; box-shadow: 0 0 5px #44ee44;
  animation: pulse 2s infinite; flex-shrink: 0;
}
@keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.3} }
.title {
  font-size: 10px; font-weight: 600; letter-spacing: 1.5px;
  color: rgba(255,255,255,0.35); text-transform: uppercase;
}
.minimize-btn {
  background: rgba(255,255,255,0.06); border: none; border-radius: 6px;
  color: rgba(255,255,255,0.4); font-size: 12px; cursor: pointer;
  padding: 2px 7px; line-height: 1.4; transition: background 0.2s;
  font-family: inherit;
}
.share-btn {
  color: #3ddc84; font-size: 9px; font-weight: 700; letter-spacing: 0.8px;
  padding: 4px 7px; margin-right: 4px;
}
.minimize-btn:hover { background: rgba(255,255,255,0.12); }
.reset-bar {
  margin: 0 -20px -14px -20px;
  padding: 9px 20px;
  background: rgba(59,130,246,0.08);
  border-top: 1px solid rgba(59,130,246,0.18);
  border-radius: 0 0 18px 18px;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
  transition: background 0.2s;
  gap: 6px;
}
.reset-bar:hover { background: rgba(59,130,246,0.16); }
.reset-bar-icon {
  font-size: 11px;
  color: rgba(255,255,255,0.25);
}
.reset-bar-txt {
  font-size: 9px; font-weight: 600;
  letter-spacing: 1.5px; text-transform: uppercase;
  color: rgba(255,255,255,0.25);
}
.big-pnl {
  font-size: 28px; font-weight: 800; letter-spacing: -1px;
  line-height: 1.1; margin: 6px 0 2px; transition: color 0.4s;
}
.big-pnl.pos { color: #3ddc84; }
.big-pnl.neg { color: #ff5f5f; }
.big-pnl.neu { color: rgba(255,255,255,0.6); }
.day-label {
  font-size: 10px; color: rgba(255,255,255,0.25);
  letter-spacing: 0.5px; margin-bottom: 14px;
}
.bar-wrap {
  height: 3px; background: rgba(255,255,255,0.07);
  border-radius: 2px; overflow: hidden; margin-bottom: 14px;
}
.bar-fill {
  height: 100%; border-radius: 2px; width: 0%;
  transition: width 0.6s ease, background 0.4s ease;
}
.bar-fill.pos { background: linear-gradient(90deg, #1a6640, #3ddc84); }
.bar-fill.neg { background: linear-gradient(90deg, #6b1a1a, #ff5f5f); }
.divider { border: none; border-top: 1px solid rgba(255,255,255,0.06); margin: 0 0 12px; }
.rows { display: flex; flex-direction: column; gap: 7px; margin-bottom: 12px; }
.stat-row { display: flex; justify-content: space-between; align-items: center; }
.stat-label { font-size: 10px; color: rgba(255,255,255,0.28); letter-spacing: 0.5px; }
.stat-val { font-size: 12px; font-weight: 600; color: rgba(255,255,255,0.55); }
.stat-val.pos { color: #3ddc84; }
.stat-val.neg { color: #ff5f5f; }
.balance-row {
  display: flex; justify-content: space-between; align-items: center;
  padding-top: 10px; border-top: 1px solid rgba(255,255,255,0.06);
  margin-bottom: 10px;
}
.bal-label { font-size: 9px; color: rgba(255,255,255,0.2); letter-spacing: 1px; text-transform: uppercase; }
.bal-val { font-size: 12px; font-weight: 600; color: rgba(255,255,255,0.5); }
.date-footer {
  text-align: center;
  padding-top: 8px;
  border-top: 1px solid rgba(255,255,255,0.06);
}
.date-txt {
  font-size: 10px; font-weight: 600;
  color: rgba(255,255,255,0.25);
}
.mini-pnl { font-size: 15px; font-weight: 700; letter-spacing: -0.5px; }
.mini-pnl.pos { color: #3ddc84; }
.mini-pnl.neg { color: #ff5f5f; }
.mini-pnl.neu { color: rgba(255,255,255,0.5); }
</style>
</head>
<body>
<div id="card">

  <!-- Normal mode -->
  <div id="normal-view">
    <div class="header">
      <div class="header-left">
        <span class="dot"></span>
        <span class="title">Total P&amp;L</span>
      </div>
      <div>
        <button class="minimize-btn share-btn" onclick="doShare()" id="share-btn">SHARE</button>
        <button class="minimize-btn" onclick="toggleMin()" id="min-btn">—</button>
      </div>
    </div>

    <div class="big-pnl neu" id="big-pnl">—</div>
    <div class="day-label" id="day-label">Loading...</div>

    <div class="bar-wrap">
      <div class="bar-fill" id="bar"></div>
    </div>

    <hr class="divider">

    <div class="rows">
      <div class="stat-row">
        <span class="stat-label">Realised</span>
        <span class="stat-val" id="realised">—</span>
      </div>
      <div class="stat-row">
        <span class="stat-label">Floating</span>
        <span class="stat-val" id="floating">—</span>
      </div>
    </div>

    <div class="balance-row">
      <span class="bal-label">Balance</span>
      <span class="bal-val" id="balance">Loading...</span>
    </div>

    <div class="date-footer">
      <span class="date-txt" id="card-date"></span>
    </div>

    <div class="reset-bar" onclick="doReset()">
      <span class="reset-bar-icon">↺</span>
      <span class="reset-bar-txt">Reset P&amp;L</span>
    </div>
  </div>

  <!-- Mini mode -->
  <div id="mini-view" style="display:none">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
      <div style="display:flex;align-items:center;gap:6px">
        <span class="dot"></span>
        <span class="mini-pnl neu" id="mini-pnl">—</span>
      </div>
      <button class="minimize-btn" onclick="toggleMin()" id="max-btn">＋</button>
    </div>
  </div>

</div>

<script>
var isMin = false;
var MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// ── Date ──────────────────────────────────────────────────
function updateDate() {
  var now  = new Date();
  var days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  var str  = days[now.getDay()] + ', ' + MONTHS[now.getMonth()] + ' ' + now.getDate() + ' ' + now.getFullYear();
  var el = document.getElementById('card-date');
  if (el) el.textContent = str;
}
updateDate();
setInterval(updateDate, 60000);

function sinceText(ms) {
  var d = new Date(ms);
  var h = d.getHours();
  var ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  var m = d.getMinutes();
  return 'Since ' + MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + h + ':' + (m < 10 ? '0' : '') + m + ' ' + ap;
}

function doReset() {
  var pnlEl = document.getElementById('big-pnl');
  if (pnlEl) { pnlEl.textContent = '$0.00'; pnlEl.className = 'big-pnl neu'; }
  var miniEl = document.getElementById('mini-pnl');
  if (miniEl) { miniEl.textContent = '$0.00'; miniEl.className = 'mini-pnl neu'; }
  var rEl = document.getElementById('realised');
  if (rEl) { rEl.textContent = '$0.00'; rEl.className = 'stat-val neu'; }
  var fEl = document.getElementById('floating');
  if (fEl) { fEl.textContent = '$0.00'; fEl.className = 'stat-val neu'; }
  var bar = document.getElementById('bar');
  if (bar) { bar.style.width = '0%'; bar.className = 'bar-fill'; }
  window.parent.postMessage({action: 'resetBalance'}, '*');
}

function doShare() {
  window.parent.postMessage({action: 'proofCard'}, '*');
}

function toggleMin() {
  isMin = !isMin;
  var card       = document.getElementById('card');
  var normalView = document.getElementById('normal-view');
  var miniView   = document.getElementById('mini-view');
  if (isMin) {
    card.classList.add('mini');
    normalView.style.display = 'none';
    miniView.style.display   = 'block';
  } else {
    card.classList.remove('mini');
    normalView.style.display = 'block';
    miniView.style.display   = 'none';
  }
}

function cls(val) { return val > 0 ? 'pos' : val < 0 ? 'neg' : 'neu'; }

window.addEventListener('message', function(e) {
  var d = e.data; if (!d) return;

  if (d.since) {
    document.getElementById('day-label').textContent = sinceText(d.since);
  }
  if (d.balance !== undefined) {
    document.getElementById('balance').textContent = d.balance;
  }
  if (d.total !== undefined) {
    var bigEl  = document.getElementById('big-pnl');
    var miniEl = document.getElementById('mini-pnl');
    var c      = cls(d.totalRaw || 0);
    bigEl.textContent  = d.total;
    bigEl.className    = 'big-pnl ' + c;
    miniEl.textContent = d.total;
    miniEl.className   = 'mini-pnl ' + c;
    var absVal = Math.abs(d.totalRaw || 0);
    var pct    = Math.min(absVal / Math.max(absVal + 1, 1) * 100, 100);
    var bar    = document.getElementById('bar');
    bar.style.width = Math.max(pct, d.totalRaw !== 0 ? 4 : 0) + '%';
    bar.className   = 'bar-fill ' + c;
  }
  if (d.realised !== undefined) {
    var el = document.getElementById('realised');
    el.textContent = d.realised;
    el.className   = 'stat-val ' + cls(d.realisedRaw || 0);
  }
  if (d.floating !== undefined) {
    var el = document.getElementById('floating');
    el.textContent = d.floating;
    el.className   = 'stat-val ' + cls(d.floatingRaw || 0);
  }
});
</script>
</body></html>`;

        this.createHTML({
            foreground: true,
            style: {
                width:  "240px",
                height: "330px",
                right:  "14px",
                top:    "14px"
            },
            html: html
        });
    }

    _num(v) {
        return (parseFloat(v) || 0).toLocaleString("en-US", {
            minimumFractionDigits: 2, maximumFractionDigits: 2
        });
    }
    _pnl(v, currency) {
        var n   = parseFloat(v) || 0;
        var abs = Math.abs(n).toLocaleString("en-US", {
            minimumFractionDigits: 2, maximumFractionDigits: 2
        });
        if (n > 0) return "+" + (currency || "$") + abs;
        if (n < 0) return "-" + (currency || "$") + abs;
        return (currency || "$") + "0.00";
    }
}
