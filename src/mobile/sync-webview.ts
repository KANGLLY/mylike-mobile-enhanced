// These scripts execute inside the WebView. Keep the actual validation and
// cover selection in parseVideoList. Only project fields used by awemeToItem
// before serializing a page across the native bridge.
export const compactListScript = String.raw`
function compactList(body) {
  try {
    // Preserve unquoted 64-bit integers before JS rounds them. Match only
    // object fields (quotes inside a JSON string are escaped).
    var data = JSON.parse(body.replace(/([,{]\s*"(?:aweme_id|max_cursor|cursor)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"'));
    if (!data || !Array.isArray(data.aweme_list) ||
        (data.status_code != null && String(data.status_code) !== '0') ||
        [0, 1, '0', '1', true, false].indexOf(data.has_more) < 0) return body;

    function cover(value) { return value && { url_list: value.url_list }; }
    return JSON.stringify({
      status_code: data.status_code, has_more: data.has_more,
      max_cursor: data.max_cursor, cursor: data.cursor,
      aweme_list: data.aweme_list.map(function(row) {
        if (!row || typeof row !== 'object') return null;
        var video = row.video, article = row.article_info;
        return {
          aweme_id: row.aweme_id, desc: row.desc, create_time: row.create_time,
          author: row.author && { nickname: row.author.nickname },
          video: video && { cover: cover(video.cover), origin_cover: cover(video.origin_cover) },
          images: Array.isArray(row.images) && row.images.length ? [cover(row.images[0])] : undefined,
          article_info: article && typeof article === 'object' && !Array.isArray(article)
            ? { article_title: article.article_title, fe_data: article.fe_data } : undefined
        };
      })
    });
  } catch (e) {
    // Preserve the original response for diagnostics and trailing-log parsing.
    return body;
  }
}
`;

// Read only the two ends of a long page. Reading body.innerText first would
// lay out every card just to throw away almost the entire string.
export const listLayoutScript = `
function pageEdge(root, reverse, limit) {
  var result = '', node = root, budget = 350;
  while (node && budget-- > 0 && result.length < limit) {
    var skip = node.hidden || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(node.nodeName);
    if (!skip && node.nodeType === 3) {
      var text = node.nodeValue || '';
      result = reverse ? text.slice(-limit) + result : result + text.slice(0, limit);
    }
    var child = !skip && (reverse ? node.lastChild : node.firstChild);
    if (child) { node = child; continue; }
    while (node && node !== root && !(reverse ? node.previousSibling : node.nextSibling)) node = node.parentNode;
    if (!node || node === root) break;
    node = reverse ? node.previousSibling : node.nextSibling;
  }
  return reverse ? result.slice(-limit) : result.slice(0, limit);
}
function findBox() {
  var cached = ctrl.box;
  if (cached && cached.isConnected && cached.scrollHeight > cached.clientHeight + 100) return cached;
  ctrl.box = null;
  // On document-scrolling pages there may never be a scrollable div. Avoid
  // measuring thousands of descendants every second while the list advances.
  var now = Date.now();
  if (!cached && now < ctrl.nextSearch && now - window.__mylikeLastListAt < 5000) return null;
  var root = document.scrollingElement;
  ctrl.nextSearch = root && root.scrollHeight > root.clientHeight + 100 ? now + 10000 : 0;
  var best = null, height = 0, fallback = null, fallbackHeight = 0;
  function consider(el) {
    if (!/^(DIV|MAIN|SECTION|UL|OL)$/.test(el.tagName) || el.clientHeight <= 300) return;
    var h = el.scrollHeight;
    if (h <= el.clientHeight + 100) return;
    if (h > height && /^(auto|scroll|overlay)$/.test(window.getComputedStyle(el).overflowY)) {
      best = el;
      height = h;
    } else if (h > fallbackHeight && el.tagName === 'DIV') {
      fallback = el;
      fallbackHeight = h;
    }
  }
  if (document.elementsFromPoint) {
    document.elementsFromPoint(window.innerWidth / 2, window.innerHeight / 2).forEach(consider);
  }
  if (!best) {
    var containers = document.querySelectorAll('div,main,section,ul,ol');
    for (var i = 0; i < containers.length; i++) consider(containers[i]);
  }
  ctrl.box = best || fallback;
  return ctrl.box;
}
`;

// Keep only unpruned media in the working set. A page may reuse a node and
// give it a new source, so watch source changes as well as inserted subtrees.
export const pruneMediaScript = `
if (window.__mylikeMediaObserver) {
  try { window.__mylikeMediaObserver.disconnect(); } catch (e) {}
  window.__mylikeMediaObserver = null;
}
var media = new Set();
window.__mylikeMediaSet = media;
function trackMedia(node) {
  if (!node || node.nodeType !== 1) return;
  if (node.matches('img,video')) media.add(node);
  if (node.childElementCount) node.querySelectorAll('img,video').forEach(function(el) { media.add(el); });
}
var mediaObserver;
if (window.MutationObserver && document.body) {
  trackMedia(document.body);
  mediaObserver = new MutationObserver(function(records) {
    records.forEach(function(record) {
      if (record.type === 'childList') record.addedNodes.forEach(trackMedia);
      else if (record.target.hasAttribute(record.attributeName)) trackMedia(record.target);
    });
  });
  window.__mylikeMediaObserver = mediaObserver;
  mediaObserver.observe(document.body, {childList:true, subtree:true, attributes:true, attributeFilter:['src','srcset']});
}
// Give Chromium an exact placeholder for old work cards. Leave the actual
// nodes in place for the site's renderer, and let it paint them again if
// they scroll back into view. Do not touch navigation, dialogs or the tail.
var canSkipCards = window.CSS && CSS.supports('content-visibility', 'auto') &&
  CSS.supports('contain-intrinsic-block-size', '100px');
var skippedCards = 0;
var workLink = 'a[href*="/video/"],a[href*="/note/"]';
function measureCard(el, cards) {
  if (!canSkipCards) return;
  var card = el.closest('li,[role="listitem"]') || el.closest(workLink);
  if (!card || cards.has(card) || card.style.contentVisibility || card.style.containIntrinsicBlockSize) return;
  if (!card.matches(workLink) && !card.querySelector(workLink)) return;
  var rect = card.getBoundingClientRect();
  if (rect.bottom >= -800 || rect.height < 60 || rect.height > window.innerHeight) return;
  var style = window.getComputedStyle(card);
  if (style.display === 'inline' || style.position === 'fixed' || style.position === 'sticky' || style.transform !== 'none') return;
  var size = rect.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
  if (size > 0) cards.set(card, size);
}
function pruneDom() {
  if (!mediaObserver) trackMedia(document.body);
  var expired = [], cards = new Map();
  // Bound layout work even when the page retains many hidden media nodes.
  // Rotate the still-visible ones behind newly inserted elements.
  var remaining = Math.min(media.size, 96);
  var iter = media.values();
  while (remaining-- > 0) {
    var el = iter.next().value;
    media.delete(el);
    if (!el.isConnected) continue;
    if (el.getBoundingClientRect().bottom < -800) {
      expired.push(el);
      measureCard(el, cards);
    } else media.add(el);
  }
  // Finish all layout reads before mutating any styles or sources.
  cards.forEach(function(size, card) {
    card.style.containIntrinsicBlockSize = size + 'px';
    card.style.contentVisibility = 'auto';
    skippedCards++;
  });
  expired.forEach(function(el) {
    if (el.tagName === 'VIDEO') { try { el.pause(); } catch (e) {} }
    el.removeAttribute('src');
    el.removeAttribute('srcset');
    if (el.tagName === 'VIDEO') { try { el.load(); } catch (e) {} }
  });
}
`;

// The scroll loop is re-injected whenever the same document receives a new
// injectedJavaScript payload. Everything it creates must be torn down first so
// one document can never run two scroll timers or two media observers.
export const SCROLL_PUSH_MIN_GAP_MS = 350;
export const SCROLL_PROBE_INITIAL_MS = 700;
export const SCROLL_PROBE_INTERVAL_MS = 1500;

export type ScrollLoopOptions = {
  opKind?: 'likes' | 'favorites';
  max: number;
  initialPaused: boolean;
};

export function scrollLoopScript(options: ScrollLoopOptions): string {
  const opKind = options.opKind ?? '';
  const max = Math.max(0, Math.floor(options.max));
  return `
if (typeof window.__mylikeCleanupScroll === 'function') { try { window.__mylikeCleanupScroll(); } catch (e) {} }
var scrollRunSeq = (window.__mylikeScrollRunSeq || 0) + 1;
window.__mylikeScrollRunSeq = scrollRunSeq;
var scrollRunId = scrollRunSeq;
window.__mylikeScrollRunId = scrollRunId;
var ctrl = window.__mylikeScrollCtrl = {paused:${options.initialPaused ? 'true' : 'false'},n:0,tick:0,box:null,runId:scrollRunId};
${pruneMediaScript}
var iv = null, probeTimer = null, pushSoonTimer = null, lastPushAt = 0;
function cleanupScroll() {
  if (iv !== null) { clearInterval(iv); iv = null; }
  if (probeTimer !== null) { clearTimeout(probeTimer); probeTimer = null; }
  if (pushSoonTimer !== null) { clearTimeout(pushSoonTimer); pushSoonTimer = null; }
  if (mediaObserver) {
    try { mediaObserver.disconnect(); } catch (e) {}
    if (window.__mylikeMediaObserver === mediaObserver) window.__mylikeMediaObserver = null;
    mediaObserver = null;
  }
  if (media && typeof media.clear === 'function') { try { media.clear(); } catch (e) {} }
  if (window.__mylikeMediaSet === media) window.__mylikeMediaSet = null;
  if (window.__mylikeScrollRunId === scrollRunId) window.__mylikeScrollRunId = 0;
  if (window.__mylikeScrollCtrl === ctrl) { ctrl.paused = true; window.__mylikeScrollCtrl = null; }
  if (window.__mylikePushSoon === pushSoon) window.__mylikePushSoon = null;
  if (window.__mylikeCleanupScroll === cleanupScroll) window.__mylikeCleanupScroll = null;
  if (window.removeEventListener) {
    try { window.removeEventListener('pagehide', cleanupScroll); } catch (e) {}
    try { window.removeEventListener('beforeunload', cleanupScroll); } catch (e) {}
  }
}
window.__mylikeCleanupScroll = cleanupScroll;
if (window.addEventListener) {
  try { window.addEventListener('pagehide', cleanupScroll); } catch (e) {}
  try { window.addEventListener('beforeunload', cleanupScroll); } catch (e) {}
}
function push(){
  if (scrollRunId !== window.__mylikeScrollRunId) return;
  if (ctrl.paused) return;
  lastPushAt = Date.now();
  var start=Date.now();
  try{window.scrollTo(0,1e9);}catch(e){}
  try{var box=findBox();if(box)box.scrollTop=1e9;}catch(e){}
  if(++ctrl.tick%3===0){
    try{pruneDom();}catch(e){if(!ctrl.pruneError){ctrl.pruneError=true;logCap('layout cleanup unavailable');}}
  }
  if(ctrl.tick%30===0)logCap('layout tick='+ctrl.tick+' cards='+skippedCards+' media='+media.size+' ms='+(Date.now()-start));
}
function schedulePushSoonIn(delay){
  pushSoonTimer = setTimeout(function(){
    pushSoonTimer = null;
    if (scrollRunId !== window.__mylikeScrollRunId || ctrl.paused) return;
    var remain = ${SCROLL_PUSH_MIN_GAP_MS} - (Date.now() - lastPushAt);
    if (remain > 0) { schedulePushSoonIn(remain); return; }
    push();
  }, delay);
}
function pushSoon(){
  if (scrollRunId !== window.__mylikeScrollRunId || ctrl.paused) return;
  if (pushSoonTimer !== null) return;
  var wait = ${SCROLL_PUSH_MIN_GAP_MS} - (Date.now() - lastPushAt);
  schedulePushSoonIn(wait > 0 ? wait : 0);
}
window.__mylikePushSoon = pushSoon;
function scheduleProbe(delay){
  if (scrollRunId !== window.__mylikeScrollRunId) return;
  probeTimer = setTimeout(function(){
    probeTimer = null;
    if (scrollRunId !== window.__mylikeScrollRunId) return;
    try{ if (window.__mylikeProbe) window.__mylikeProbe(); }catch(e){}
    if (scrollRunId === window.__mylikeScrollRunId) scheduleProbe(${SCROLL_PROBE_INTERVAL_MS});
  }, delay);
}
scheduleProbe(${SCROLL_PROBE_INITIAL_MS});
iv=setInterval(function(){
  if (scrollRunId !== window.__mylikeScrollRunId) return;
  if (ctrl.paused) return;
  push();
  // The initial page can take longer to render than the entire top-scan
  // scroll budget. The native idle/total timers still bound page loading.
  if(window.__mylikeLastListAt && ++ctrl.n>${max}){
    try{window.ReactNativeWebView.postMessage(JSON.stringify({__mylikeScrollEnd:true,op:'${opKind}'}));}catch(e){}
    cleanupScroll();
  }
},1000);
push();
`;
}
