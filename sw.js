"use strict";

/* バージョンを上げると新しいキャッシュが作られ、運営画面に「新しい版に切り替え」バナーが出る。
   進行中の大会の途中で勝手にリロードしないよう、installでは skipWaiting() を呼ばない。 */
/* css/・js/・index.html のどれかを変えたら、python tools/bump_version.py で番号を上げる
   （index.html と js/ の ?v= も一緒に変わる）。?v= を付けるのは、CDNに残った古いファイルと新しい index.html が混ざるのを防ぐため。 */
var ASSET_VERSION = "4";
var CACHE_VERSION = "dealth-shell-v" + ASSET_VERSION;
var FONT_CACHE = "dealth-fonts-v1";

var PRECACHE_PATHS = [
  "./",
  "./index.html",
  "./css/app.css?v=" + ASSET_VERSION,
  "./js/https-redirect.js?v=" + ASSET_VERSION,
  "./js/app.js?v=" + ASSET_VERSION,
  "./js/main.js?v=" + ASSET_VERSION,
  "./js/players.js?v=" + ASSET_VERSION,
  "./js/seats.js?v=" + ASSET_VERSION,
  "./js/new-table.js?v=" + ASSET_VERSION,
  "./js/results.js?v=" + ASSET_VERSION,
  "./js/payout.js?v=" + ASSET_VERSION,
  "./js/state-parse.js?v=" + ASSET_VERSION,
  "./js/state.js?v=" + ASSET_VERSION,
  "./js/template-store.js?v=" + ASSET_VERSION,
  "./js/tournament.js?v=" + ASSET_VERSION,
  "./js/util.js?v=" + ASSET_VERSION,
  "./privacy.html",
  "./terms.html",
  "./manifest.webmanifest",
  "./supabase-config.js",
  "./dealth-logo.svg",
  "./dealth-symbol.svg",
  "./dealth-icon-512.png",
  "./vendor/qrcode.min.js",
  "./vendor/supabase.js"
];

var skipWaitingApproved = false;

self.addEventListener("install", function(event){
  event.waitUntil(
    caches.open(CACHE_VERSION).then(function(cache){
      return Promise.all(PRECACHE_PATHS.map(function(relPath){
        var req = new Request(relPath, {cache: "reload"});
        return fetch(req).then(function(res){
          if(!res || !res.ok){
            throw new Error("Failed to precache " + relPath + " (" + (res && res.status) + ")");
          }
          return cache.put(relPath, res);
        });
      }));
    })
  );
});

self.addEventListener("activate", function(event){
  event.waitUntil(
    caches.keys().then(function(keys){
      return Promise.all(keys.map(function(key){
        if(key !== CACHE_VERSION && key !== FONT_CACHE && key.indexOf("dealth-") === 0){
          return caches.delete(key);
        }
        return Promise.resolve();
      }));
    }).then(function(){
      /* installでskipWaitingを呼ばないため、旧版が動いている最中にここへ来るのは
         全タブ閉鎖後か運営者が更新ボタンを押したときのみ。初回導入時は即座にオフライン対応を有効化する */
      return self.clients.claim();
    })
  );
});

self.addEventListener("message", function(event){
  if(event.data && event.data.type === "SKIP_WAITING"){
    skipWaitingApproved = true;
    self.skipWaiting();
  }
});

function resolveSameOriginCacheKey(url, isNavigate){
  var scopePath = new URL("./", self.registration.scope).pathname;
  var rel = url.pathname.indexOf(scopePath) === 0
    ? "./" + url.pathname.slice(scopePath.length)
    : null;
  if(rel === "./" || rel === "./index.html"){
    return "./index.html";
  }
  if(rel === "./privacy.html" || rel === "./terms.html"){
    return rel;
  }
  if(isNavigate && rel && rel.indexOf(".") < 0){
    return "./index.html";
  }
  /* css/ と js/ は版ごとに別のファイルとして扱う */
  if(rel && (rel.indexOf("./css/") === 0 || rel.indexOf("./js/") === 0)){
    return rel + url.search;
  }
  return rel;
}

self.addEventListener("fetch", function(event){
  var req = event.request;
  if(req.method !== "GET") return;
  var url;
  try{
    url = new URL(req.url);
  }catch(e){
    return;
  }

  /* Google Fonts: オンライン時にキャッシュし、オフライン時は即座にシステムフォントへフォールバック */
  if(url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com"){
    event.respondWith(
      caches.open(FONT_CACHE).then(function(cache){
        return cache.match(req).then(function(cached){
          if(cached) return cached;
          return fetch(req).then(function(res){
            if(res && (res.ok || res.type === "opaque")){
              cache.put(req, res.clone());
            }
            return res;
          }).catch(function(){
            if(url.hostname === "fonts.googleapis.com"){
              return new Response("/* offline fallback */", {
                status: 200,
                headers: {"Content-Type": "text/css; charset=utf-8"}
              });
            }
            return Response.error();
          });
        });
      })
    );
    return;
  }

  /* Supabase API / Edge Functions / Realtime 等の外部通信は横取りしない */
  if(url.origin !== self.location.origin) return;
  /* sw.js 自体は常にブラウザ標準の更新チェックに任せる */
  if(url.pathname.slice(-6) === "/sw.js") return;

  var isNavigate = req.mode === "navigate";
  var cacheKey = resolveSameOriginCacheKey(url, isNavigate);

  event.respondWith(
    caches.open(CACHE_VERSION).then(function(cache){
      var lookup = cacheKey ? cache.match(cacheKey) : cache.match(req);
      return lookup.then(function(cached){
        if(cached) return cached;
        if(isNavigate){
          return cache.match("./index.html").then(function(shell){
            return shell || fetch(req);
          });
        }
        return fetch(req).then(function(res){
          if(res && res.ok && cacheKey){
            cache.put(cacheKey, res.clone());
          }
          return res;
        });
      });
    })
  );
});
