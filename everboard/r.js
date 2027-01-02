/* 경기 결과 쪽 (2026-12-24) — 에버보드의 QR을 폰 카메라로 찍은 분이 앱 없이 그 판의 결과를 본다.
 *
 * 하는 일: 주소의 # 뒤에서 문서 ID와 열쇠를 꺼내고, Firestore에서 암호 덩어리를 받아 **이 브라우저 안에서** 풀어 그린다.
 * 규칙(글의 꼴·AAD·덩어리 앞머리)은 앱의 src/utils/qrShareCore.js와 같다. 맞대 보는 시험: src/utils/__tests__/resultPage.test.js
 *
 * ★ 열쇠는 # 뒤에만 있다. 브라우저는 # 뒤를 서버로 보내지 않는다 — 그러니 이 파일 어디서도 열쇠를 주소의 ? 뒤나
 *   요청 본문·머리에 싣지 말 것. 바깥으로 나가는 요청은 firestore.googleapis.com에 문서 ID로 묻는 것 하나뿐이다(r.html의 CSP).
 * ★ 바깥 스크립트를 부르지 않는다. 압축 풀기도 직접 한다 — DecompressionStream은 iOS 16.4부터라 옛 아이폰에서 안 된다.
 * ★ 숫자를 계산하지 않는다. 보내는 앱이 실어 준 값(view)을 그리기만 한다(src/utils/qrViewCore.js).
 * ★ 이름은 남이 적은 글이다. innerHTML을 쓰지 않는다 — 전부 textContent로 넣는다.
 */
(() => {
  const VIEW_VERSION = 1;
  const BLOB_VERSION = 1;
  const SEAL_OVERHEAD = 12 + 16;
  /** 푼 글의 상한. 앱(MAX_TEXT_BYTES)과 같다. */
  const TEXT_MAX = 16 * 1024 * 1024;
  /**
   * 앱으로 넘기는 주소의 상한(글자). 안드로이드는 앱 사이에 넘기는 자료가 1MB를 넘으면 그 자리에서 죽고,
   * 긴 주소를 자르는 브라우저도 있어 넉넉히 작게 둔다. 4인 8판이 2만, 20판이 5만 글자쯤이라 하루 모임은 대개 들어간다.
   */
  const LINK_MAX = 60000;
  const TIMEOUT_MS = 20000;

  class PageError extends Error {
    constructor(code) { super(code); this.code = code; }
  }

  // ─────────────────── 주소와 base64 ───────────────────

  const ID22 = /^[A-Za-z0-9_-]{22}$/;

  /** 주소의 # 뒤 → { docId, key } 또는 { error }. 앱의 parseQrText와 같은 갈래다. */
  function readCode(hash) {
    const head = /^#?EVB(\d+)\.(.*)$/.exec(String(hash ?? '').trim());
    if (!head) return { error: 'none' };
    if (Number(head[1]) > 1) return { error: 'tooNew' };
    const parts = head[2].split('.');
    if (Number(head[1]) !== 1 || parts.length !== 2 || !ID22.test(parts[0]) || !ID22.test(parts[1])
      || /^__.*__$/.test(parts[0])) return { error: 'broken' };
    return { docId: parts[0], key: fromBase64(parts[1]) };
  }

  /** base64·base64url → 바이트 */
  function fromBase64(text) {
    const bin = atob(String(text).replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** 바이트 → base64url. 앱으로 넘기는 주소에 그대로 쓴다. */
  function toBase64Url(bytes) {
    let bin = '';
    // 한 번에 다 넘기면 긴 기록에서 인자 수 한도를 넘는다
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // ─────────────────── 압축 풀기 (raw deflate, RFC 1951) ───────────────────

  const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  /** 부호 길이 목록 → 길이별 개수와 기호 순서 (정규 허프만) */
  function huffman(lengths) {
    const count = new Uint16Array(16);
    for (const n of lengths) count[n] += 1;
    count[0] = 0;
    const at = new Uint16Array(16);
    let left = 1;
    for (let i = 1; i < 16; i += 1) {
      left = left * 2 - count[i];
      if (left < 0) throw new PageError('broken');
      at[i] = i > 1 ? at[i - 1] + count[i - 1] : 0;
    }
    const symbol = new Uint16Array(lengths.length);
    lengths.forEach((n, i) => { if (n) { symbol[at[n]] = i; at[n] += 1; } });
    return { count, symbol };
  }

  const FIXED = (() => {
    const lit = [];
    for (let i = 0; i < 288; i += 1) lit.push(i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8);
    return { lit: huffman(lit), dist: huffman(new Array(30).fill(5)) };
  })();

  /** 압축을 푼다. 상한을 넘거나 깨졌으면 던진다 — 푸는 동안 잰다(다 풀고 재면 부푸는 덩어리를 못 막는다). */
  function inflate(input, cap = TEXT_MAX) {
    let out = new Uint8Array(Math.min(cap, Math.max(1024, input.length * 6)));
    let size = 0;
    let pos = 0;
    let acc = 0;
    let have = 0;
    const need = (extra) => {
      if (size + extra > cap) throw new PageError('tooBig');
      if (size + extra <= out.length) return;
      const next = new Uint8Array(Math.min(cap, Math.max(out.length * 2, size + extra)));
      next.set(out.subarray(0, size));
      out = next;
    };
    const bits = (n) => {
      while (have < n) {
        if (pos >= input.length) throw new PageError('broken');
        acc |= input[pos] << have;
        pos += 1;
        have += 8;
      }
      const v = acc & ((1 << n) - 1);
      acc >>>= n;
      have -= n;
      return v;
    };
    const decode = ({ count, symbol }) => {
      let code = 0;
      let first = 0;
      let index = 0;
      for (let len = 1; len < 16; len += 1) {
        code |= bits(1);
        const n = count[len];
        if (code - first < n) return symbol[index + (code - first)];
        index += n;
        first = (first + n) << 1;
        code <<= 1;
      }
      throw new PageError('broken');
    };
    const block = (lit, dist) => {
      for (;;) {
        const sym = decode(lit);
        if (sym === 256) return;
        if (sym < 256) { need(1); out[size] = sym; size += 1; } else {
          const l = sym - 257;
          if (l >= LEN_BASE.length) throw new PageError('broken');
          const len = LEN_BASE[l] + bits(LEN_EXTRA[l]);
          const d = decode(dist);
          if (d >= DIST_BASE.length) throw new PageError('broken');
          const back = DIST_BASE[d] + bits(DIST_EXTRA[d]);
          if (back > size) throw new PageError('broken');
          need(len);
          for (let i = 0; i < len; i += 1) { out[size] = out[size - back]; size += 1; }
        }
      }
    };

    let last = 0;
    while (!last) {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        acc = 0;
        have = 0;
        if (pos + 4 > input.length) throw new PageError('broken');
        const len = input[pos] | (input[pos + 1] << 8);
        if (((input[pos + 2] | (input[pos + 3] << 8)) ^ 0xffff) !== len || pos + 4 + len > input.length) throw new PageError('broken');
        pos += 4;
        need(len);
        out.set(input.subarray(pos, pos + len), size);
        size += len;
        pos += len;
      } else if (type === 1) block(FIXED.lit, FIXED.dist);
      else if (type === 2) {
        const nlit = bits(5) + 257;
        const ndist = bits(5) + 1;
        const nclen = bits(4) + 4;
        const clen = new Array(19).fill(0);
        for (let i = 0; i < nclen; i += 1) clen[CLEN_ORDER[i]] = bits(3);
        const code = huffman(clen);
        const lengths = [];
        while (lengths.length < nlit + ndist) {
          const sym = decode(code);
          if (sym < 16) lengths.push(sym);
          else {
            if (sym === 16 && lengths.length === 0) throw new PageError('broken');
            const value = sym === 16 ? lengths[lengths.length - 1] : 0;
            const times = sym === 16 ? 3 + bits(2) : sym === 17 ? 3 + bits(3) : 11 + bits(7);
            for (let i = 0; i < times; i += 1) lengths.push(value);
          }
        }
        if (lengths.length > nlit + ndist) throw new PageError('broken');
        block(huffman(lengths.slice(0, nlit)), huffman(lengths.slice(nlit)));
      } else throw new PageError('broken');
    }
    return out.subarray(0, size);
  }

  // ─────────────────── 받아서 풀기 ───────────────────

  /** 응답 → 실패 갈래. 앱의 classifyRelayResponse('get')와 같다. 성공이면 null. */
  function failureOf(status, json) {
    if (status >= 200 && status < 300) return null;
    const code = json?.error?.status ?? '';
    if (status === 429 || code === 'RESOURCE_EXHAUSTED') return 'quota';
    if (status === 404 || code === 'NOT_FOUND') return 'gone';
    if (status === 403 || code === 'PERMISSION_DENIED') return 'expired';
    return 'server';
  }

  // 웹 키는 싣지 않는다 (2026-12-25). 규칙이 허락하는 읽기에는 키가 필요 없고(실제 서버로 확인), 공개 저장소에 두면 깃허브가 「비밀 노출」 알림을 보낸다.
  const docUrl = ({ project }, docId) =>
    `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/qr/${docId}`;

  /** 덩어리 → 압축된 기록. 암호 풀기는 브라우저의 AES-GCM이 한다. */
  async function unseal(blob, docId, key, subtle) {
    if (blob.length < 1 + SEAL_OVERHEAD || blob[0] < BLOB_VERSION) throw new PageError('broken');
    if (blob[0] > BLOB_VERSION) throw new PageError('tooNew');
    try {
      const secret = await subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
      return new Uint8Array(await subtle.decrypt({
        name: 'AES-GCM', iv: blob.slice(1, 13), additionalData: new TextEncoder().encode(`EVB1|${docId}`), tagLength: 128,
      }, secret, blob.slice(13)));
    } catch {
      throw new PageError('broken');
    }
  }

  /** 문서를 받아 압축된 기록까지. 서버에 보내는 것은 문서 ID뿐이다. */
  async function fetchPacked(relay, { docId, key }, { fetch, subtle }) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let status;
    let json = null;
    try {
      const res = await fetch(docUrl(relay, docId), { signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
      status = res.status;
      try { json = await res.json(); } catch { json = null; }
    } catch {
      throw new PageError('offline');
    } finally {
      clearTimeout(timer);
    }
    const failed = failureOf(status, json);
    if (failed) throw new PageError(failed);
    const value = json?.fields?.blob?.bytesValue;
    if (typeof value !== 'string' || !value) throw new PageError('broken');
    let blob;
    try { blob = fromBase64(value); } catch { throw new PageError('broken'); }
    return unseal(blob, docId, key, subtle);
  }

  /** 압축된 기록 → 보여 줄 것. 숫자가 없거나 더 새 꼴이면 games가 null이다(이름만 보인다). */
  function readShare(packed) {
    const text = new TextDecoder().decode(inflate(packed));
    let share;
    try { share = JSON.parse(text); } catch { throw new PageError('broken'); }
    if (!share || share.format !== 'billiards-games') throw new PageError('broken');
    const { view } = share;
    const ok = view && view.v === VIEW_VERSION && Array.isArray(view.games) && view.games.length > 0
      && view.games.every((g) => Array.isArray(g?.teams) && g.teams.every((team) => Array.isArray(team?.players)));
    return {
      title: String(share.session?.title ?? '').trim(),
      sender: String(share.sender?.name ?? '').trim(),
      people: (Array.isArray(share.people) ? share.people : []).map((p) => String(p?.name ?? '').trim()).filter(Boolean),
      count: Array.isArray(share.data?.games) ? share.data.games.length : 0,
      games: ok ? view.games : null,
    };
  }

  /**
   * 앱으로 넘기는 주소. 기록을 통째로 싣는다 — 앱을 까는 사이 보낸 분이 QR을 닫아도 담을 수 있다.
   * ★ 이 주소는 폰 안에서 앱을 부르는 데만 쓰인다. 인터넷으로 나가지 않는다.
   * ★ 안드로이드의 intent://는 앱이 없으면 스토어 쪽으로 간다. 아이폰에는 그런 길이 없어 「앱 받기」를 먼저 둔다.
   * @param stamp 누를 때마다 다른 값. 앱이 같은 주소를 두 번 받으면(뒤에서 되살아날 때) 한 번만 연다
   */
  function appLink({ packed, stamp, android, store }) {
    const data = toBase64Url(packed);
    if (data.length > LINK_MAX) return null;
    const rest = `r?t=${stamp}&d=${data}`;
    return android
      ? `intent://${rest}#Intent;scheme=billiards;S.browser_fallback_url=${encodeURIComponent(store)};end`
      : `billiards://${rest}`;
  }

  function deviceOf({ userAgent = '', maxTouchPoints = 0 } = {}) {
    if (/iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return 'ios';
    return /Android/i.test(userAgent) ? 'android' : 'pc';
  }

  // ─────────────────── 문구 ───────────────────
  // 종목·대·끝난 까닭은 앱의 i18n과 같은 말이다(시험이 맞대 본다).

  const WORDS = {
    ko: {
      brand: '에버보드', title: '경기 결과', loading: '결과를 불러오는 중입니다', from: '{name} 님이 보낸 결과', gamesCount: '경기 {n}판',
      discipline: { '3c': '3쿠션', '4b': '4구', straight: '자유구', balkline: '보크라인', '1c': '1쿠션' },
      table: { large: '대대', medium: '중대' }, bank: '{n}점제', double: '복식', side: '{side}편', solo: '혼자 연습',
      end: { stopped: '중단', timeLimit: '시간 제한', inningLimit: '이닝 제한', shootout: '승부치기' },
      endAmount: { timeLimit: '{n}분 제한', inningLimit: '{n}이닝 제한', shootout: '승부치기 {n}라운드' },
      rank: '{n}위', draw: '무승부', suji: '수지 {n}', count: '{n}개',
      point: '.', score: '점수', innings: '이닝', average: '에버리지', highrun: '하이런', grid: '이닝별 점수',
      finish: '알다마를 {a}이닝에 채웠고, 마무리까지 {b}이닝 썼습니다', cushion: '쿠{n}', bankShot: '뱅{n}',
      noView: '점수는 에버보드에 담으면 보입니다.',
      keepTitle: '내 기록으로 담기', keepBody: '에버보드에 담으면 이 결과가 내 에버리지와 상대 전적에 들어갑니다. 회원가입은 없습니다.',
      get: '1. 에버보드 받기', getSub: '이미 있으면 건너뛰세요', put: '2. 에버보드에 담기', putSub: '앱이 열리고 담기 창이 뜹니다',
      keepHint: '앱을 받은 뒤 이 화면으로 돌아와 2번을 눌러 주세요. 담기 창이 안 뜨면 스토어에서 에버보드를 업데이트한 뒤 다시 눌러 주세요.',
      tooLong: '판이 많아 여기서 바로 담을 수 없습니다. 에버보드를 받은 뒤 기록 탭 → 「경기 받기」 → 「QR 찍기」로 보내는 폰의 QR을 찍어 주세요.',
      pc: '폰에서 이 QR을 찍으면 에버보드에 담을 수 있습니다.',
      privacy: '이 결과는 보낸 분의 폰에서 암호화되어 왔고, 여는 열쇠는 이 주소에만 들어 있습니다. 에버보드 개발자도 볼 수 없습니다. 보낸 분이 QR을 닫거나 30분이 지나면 새로 열 수 없습니다.',
      about: '에버보드 알아보기', policy: '개인정보처리방침', retry: '다시 시도',
      error: {
        none: '보내는 폰의 QR을 다시 찍어 주세요. 주소에 결과를 여는 글자가 빠져 있습니다.',
        offline: '인터넷에 연결되지 않았습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
        quota: '지금은 이용이 많아 열 수 없습니다. 잠시 뒤 다시 시도하거나, 보내는 분에게 파일로 보내 달라고 해 주세요.',
        gone: '보낸 분이 QR을 닫아 더 열 수 없습니다. QR을 다시 띄워 달라고 해 주세요.',
        expired: '시간이 지났거나 지금은 열 수 없는 결과입니다. 보내는 폰에서 QR을 다시 만들어 달라고 해 주세요.',
        tooNew: '더 새 버전의 에버보드에서 보낸 결과입니다. 이 화면을 새로 고쳐 보고, 그래도 안 되면 에버보드를 업데이트해 앱으로 받아 주세요.',
        tooBig: '기록이 너무 커서 여기서 열 수 없습니다. 보내는 분에게 파일로 보내 달라고 해 주세요.',
        broken: '결과를 풀지 못했습니다. 보내는 폰의 QR을 다시 찍어 주세요.',
        server: '결과를 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
        old: '이 브라우저에서는 열 수 없습니다. 사파리나 크롬으로 QR을 다시 찍어 주세요.',
      },
    },
    en: {
      brand: 'Everboard', title: 'Game result', loading: 'Loading the result', from: 'Result sent by {name}', gamesCount: '{n} games',
      discipline: { '3c': '3-Cushion', '4b': '4-Ball', straight: 'Libre', balkline: 'Balkline', '1c': '1-Cushion' },
      table: { large: '2.84 m', medium: 'Small' }, bank: '{n}-pt bank', double: 'Doubles', side: 'Team {side}', solo: 'Solo practice',
      end: { stopped: 'Stopped early', timeLimit: 'Time limit', inningLimit: 'Inning limit', shootout: 'Shootout' },
      endAmount: { timeLimit: '{n}-minute limit', inningLimit: '{n}-inning limit', shootout: 'Shootout round {n}' },
      rank: '#{n}', draw: 'Draw', suji: 'Target {n}', count: '{n}',
      point: '.', score: 'Score', innings: 'Innings', average: 'Average', highrun: 'High run', grid: 'Score by inning',
      finish: 'Reached the target in {a} {a|inning|innings} and finished in {b}', cushion: 'C{n}', bankShot: 'B{n}',
      noView: 'Save it to Everboard to see the scores.',
      keepTitle: 'Add it to your records', keepBody: 'Save it to Everboard and this result counts toward your average and head-to-head record. No sign-up.',
      get: '1. Get Everboard', getSub: 'Skip this if you already have it', put: '2. Save to Everboard', putSub: 'The app opens with this result',
      keepHint: 'After installing, come back to this page and tap “2. Save to Everboard”. If the app opens without the result, update Everboard in the store and tap it again.',
      tooLong: 'There are too many games to save from here. In Everboard, open Records → “Receive” → “Scan QR” and scan the code on the sender’s phone.',
      pc: 'Scan the QR with your phone to save this to Everboard.',
      privacy: 'This result was encrypted on the sender’s phone, and the key is only in this link. Not even the Everboard developer can read it. Once the sender closes the QR or 30 minutes pass, it can’t be opened again.',
      about: 'About Everboard', policy: 'Privacy policy', retry: 'Try again',
      error: {
        none: 'Please scan the QR on the sender’s phone again. This link is missing the part that opens the result.',
        offline: 'You’re offline. Check your connection and try again.',
        quota: 'Too many people are using this right now. Try again later, or ask the sender for a file instead.',
        gone: 'The sender closed the QR, so this can’t be opened any more. Ask them to show it again.',
        expired: 'This result has expired or can’t be opened right now. Ask the sender to make a new QR.',
        tooNew: 'This was sent from a newer version of Everboard. Refresh this page, and if that doesn’t help, update Everboard and receive it in the app.',
        tooBig: 'This record is too large to open here. Ask the sender for a file instead.',
        broken: 'The result couldn’t be opened. Please scan the QR on the sender’s phone again.',
        server: 'The result couldn’t be loaded. Try again in a moment.',
        old: 'This browser can’t open the result. Scan the QR again with Safari or Chrome.',
      },
    },
    tr: {
      brand: 'Everboard', title: 'Maç sonucu', loading: 'Sonuç yükleniyor', from: 'Gönderen: {name}', gamesCount: '{n} maç',
      discipline: { '3c': '3 Bant', '4b': '4 Top', straight: 'Serbest', balkline: 'Balkline', '1c': 'Tek Bant' },
      table: { large: '2,84 m', medium: 'Küçük' }, bank: 'brikol {n} sayı', double: 'Eşli', side: 'Takım {side}', solo: 'Tek başına antrenman',
      end: { stopped: 'Erken bitirildi', timeLimit: 'Süre sınırı', inningLimit: 'Istaka sınırı', shootout: 'Penaltı atışları' },
      endAmount: { timeLimit: 'En fazla {n} dk', inningLimit: 'En fazla {n} ıstaka', shootout: 'Penaltı atışları {n}. tur' },
      rank: '{n}.', draw: 'Berabere', suji: 'Hedef {n}', count: '{n}',
      point: ',', score: 'Sayı', innings: 'Istaka', average: 'Ortalama', highrun: 'En yüksek seri', grid: 'Istaka ıstaka sayılar',
      finish: 'Hedefe {a} ıstakada ulaşıldı, bitiriş vuruşlarıyla toplam {b} ıstaka sürdü', cushion: 'Ü{n}', bankShot: 'B{n}',
      noView: 'Sayıları görmek için sonucu Everboard’a kaydedin.',
      keepTitle: 'Kendi kaydınıza ekleyin', keepBody: 'Everboard’a kaydederseniz bu sonuç ortalamanıza ve rakiplerinize karşı sonuçlarınıza eklenir. Üyelik gerekmez.',
      get: '1. Everboard’u indirin', getSub: 'Telefonunuzda varsa bu adımı atlayın', put: '2. Everboard’a kaydedin', putSub: 'Uygulama bu sonuçla açılır',
      keepHint: 'Uygulamayı indirdikten sonra bu sayfaya dönüp 2. adıma dokunun. Uygulama sonuç olmadan açılırsa Everboard’u mağazadan güncelleyip yeniden dokunun.',
      tooLong: 'Buradan kaydetmek için çok fazla maç var. Everboard’da Kayıtlar → “İçe aktar” → “QR tara” yolunu izleyip gönderen telefondaki kodu tarayın.',
      pc: 'Everboard’a kaydetmek için QR kodunu telefonunuzla tarayın.',
      privacy: 'Bu sonuç gönderenin telefonunda şifrelendi ve anahtarı yalnızca bu bağlantıda. Everboard’un geliştiricisi bile göremez. Gönderen QR kodunu kapatınca veya 30 dakika geçince yeniden açılamaz.',
      about: 'Everboard hakkında', policy: 'Gizlilik politikası', retry: 'Tekrar dene',
      error: {
        none: 'Lütfen gönderen telefondaki QR kodunu yeniden tarayın. Bağlantıda sonucu açan kısım eksik.',
        offline: 'İnternet bağlantısı yok. Bağlantınızı kontrol edip tekrar deneyin.',
        quota: 'Şu anda çok fazla kişi kullanıyor. Biraz sonra tekrar deneyin veya gönderenden dosya olarak göndermesini isteyin.',
        gone: 'Gönderen QR kodunu kapattığı için artık açılamıyor. Kodu yeniden göstermesini isteyin.',
        expired: 'Bu sonucun süresi doldu veya şu anda açılamıyor. Gönderenden yeni bir QR kodu oluşturmasını isteyin.',
        tooNew: 'Bu sonuç Everboard’un daha yeni bir sürümünden gönderilmiş. Sayfayı yenileyin. Yine olmazsa Everboard’u güncelleyip uygulamada alın.',
        tooBig: 'Bu kayıt burada açılamayacak kadar büyük. Gönderenden dosya olarak göndermesini isteyin.',
        broken: 'Sonuç açılamadı. Gönderen telefondaki QR kodunu yeniden tarayın.',
        server: 'Sonuç alınamadı. Biraz sonra tekrar deneyin.',
        old: 'Bu tarayıcı sonucu açamıyor. QR kodunu Safari veya Chrome ile yeniden tarayın.',
      },
    },
    es: {
      brand: 'Everboard', title: 'Resultado de la partida', loading: 'Cargando el resultado', from: 'Enviado por {name}', gamesCount: '{n} partidas',
      discipline: { '3c': '3 bandas', '4b': '4 bolas', straight: 'Libre', balkline: 'Cuadro', '1c': '1 banda' },
      table: { large: '2.84 m', medium: 'Pequeña' }, bank: 'bricol {n} {n|pt|pts}', double: 'Parejas', side: 'Equipo {side}', solo: 'Práctica en solitario',
      end: { stopped: 'Interrumpida', timeLimit: 'Límite de tiempo', inningLimit: 'Límite de entradas', shootout: 'Desempate' },
      endAmount: { timeLimit: 'Máximo {n} min', inningLimit: 'Máximo {n} entradas', shootout: 'Desempate, ronda {n}' },
      rank: '{n}.º', draw: 'Empate', suji: 'Distancia {n}', count: '{n}',
      point: '.', score: 'Puntos', innings: 'Entradas', average: 'Promedio', highrun: 'Serie mayor', grid: 'Puntos por entrada',
      finish: 'Llegó a la distancia en {a} {a|entrada|entradas} y terminó en {b}', cushion: 'T{n}', bankShot: 'B{n}',
      noView: 'Guárdalo en Everboard para ver los puntos.',
      keepTitle: 'Guárdalo en tu historial', keepBody: 'Si lo guardas en Everboard, este resultado cuenta para tu promedio y tu cara a cara. Sin registrarte.',
      get: '1. Descarga Everboard', getSub: 'Si ya lo tienes, salta este paso', put: '2. Guárdalo en Everboard', putSub: 'La app se abre con este resultado',
      keepHint: 'Después de instalarla, vuelve a esta página y toca el 2. Si la app se abre sin el resultado, actualiza Everboard en la tienda y vuelve a tocar.',
      tooLong: 'Hay demasiadas partidas para guardarlas desde aquí. En Everboard, abre Historial → “Recibir” → “Escanear QR” y apunta al teléfono que envía.',
      pc: 'Escanea el QR con tu teléfono para guardarlo en Everboard.',
      privacy: 'Este resultado se cifró en el teléfono de quien lo envió y la clave solo está en este enlace. Ni siquiera el desarrollador de Everboard puede verlo. Cuando esa persona cierra el QR o pasan 30 minutos, ya no se puede volver a abrir.',
      about: 'Sobre Everboard', policy: 'Política de privacidad', retry: 'Reintentar',
      error: {
        none: 'Vuelve a escanear el QR del teléfono que envía. A este enlace le falta la parte que abre el resultado.',
        offline: 'Sin conexión a internet. Revisa tu conexión e inténtalo de nuevo.',
        quota: 'Ahora mismo hay demasiada gente usándolo. Inténtalo más tarde o pide que te lo envíen como archivo.',
        gone: 'Quien lo envió cerró el QR y ya no se puede abrir. Pídele que lo muestre otra vez.',
        expired: 'Este resultado caducó o no se puede abrir ahora. Pide que creen un QR nuevo.',
        tooNew: 'Este resultado se envió desde una versión más nueva de Everboard. Recarga la página y, si no funciona, actualiza Everboard y recíbelo en la app.',
        tooBig: 'Son demasiadas partidas para abrirlas aquí. Pide que te las envíen como archivo.',
        broken: 'No se pudo abrir el resultado. Vuelve a escanear el QR del teléfono que envía.',
        server: 'No se pudo cargar el resultado. Inténtalo de nuevo en un momento.',
        old: 'Este navegador no puede abrir el resultado. Escanea el QR otra vez con Safari o Chrome.',
      },
    },
    vi: {
      brand: 'Everboard', title: 'Kết quả trận đấu', loading: 'Đang tải kết quả', from: 'Người gửi: {name}', gamesCount: '{n} trận',
      discipline: { '3c': '3 băng', '4b': '4 bi', straight: 'Phăng (Libre)', balkline: 'Cadre', '1c': '1 băng' },
      table: { large: '2,84 m', medium: 'Bàn nhỏ' }, bank: 'A băng {n} điểm', double: 'Đánh đôi', side: 'Đội {side}', solo: 'Tập một mình',
      end: { stopped: 'Dừng sớm', timeLimit: 'Giới hạn thời gian', inningLimit: 'Giới hạn lượt cơ', shootout: 'Luân lưu' },
      endAmount: { timeLimit: 'Tối đa {n} phút', inningLimit: 'Tối đa {n} lượt cơ', shootout: 'Luân lưu vòng {n}' },
      rank: 'Hạng {n}', draw: 'Hòa', suji: 'Chạm {n}', count: '{n}',
      point: ',', score: 'Điểm', innings: 'Lượt cơ', average: 'Trung bình', highrun: 'Series cao nhất', grid: 'Điểm từng lượt cơ',
      finish: 'Đạt mục tiêu sau {a} lượt cơ, tính cả cú kết thúc là {b} lượt cơ', cushion: 'B{n}', bankShot: 'A{n}',
      noView: 'Hãy lưu vào Everboard để xem điểm.',
      keepTitle: 'Lưu vào lịch sử của bạn', keepBody: 'Lưu vào Everboard thì kết quả này được tính vào trung bình và thành tích đối đầu của bạn. Không cần đăng ký.',
      get: '1. Tải Everboard', getSub: 'Đã có thì bỏ qua bước này', put: '2. Lưu vào Everboard', putSub: 'Ứng dụng sẽ mở kết quả này',
      keepHint: 'Cài xong, hãy quay lại trang này và chạm bước 2. Nếu ứng dụng mở ra mà không có kết quả, hãy cập nhật Everboard trên cửa hàng rồi chạm lại.',
      tooLong: 'Có quá nhiều trận để lưu từ đây. Trong Everboard, mở Lịch sử → “Nhận” → “Quét QR” rồi quét mã trên điện thoại gửi.',
      pc: 'Quét mã QR bằng điện thoại để lưu vào Everboard.',
      privacy: 'Kết quả này được mã hóa trên điện thoại của người gửi và khóa giải mã chỉ nằm trong liên kết này. Ngay cả nhà phát triển Everboard cũng không xem được. Khi người gửi đóng mã QR hoặc sau 30 phút, kết quả không mở lại được nữa.',
      about: 'Về Everboard', policy: 'Chính sách quyền riêng tư', retry: 'Thử lại',
      error: {
        none: 'Hãy quét lại mã QR trên điện thoại gửi. Liên kết này thiếu phần để mở kết quả.',
        offline: 'Không có kết nối internet. Hãy kiểm tra kết nối rồi thử lại.',
        quota: 'Hiện có quá nhiều người đang dùng. Hãy thử lại sau, hoặc nhờ người gửi chuyển bằng tệp.',
        gone: 'Người gửi đã đóng mã QR nên không mở được nữa. Hãy nhờ họ mở lại mã.',
        expired: 'Kết quả này đã hết hạn hoặc hiện không mở được. Hãy nhờ người gửi tạo mã QR mới.',
        tooNew: 'Kết quả này được gửi từ phiên bản Everboard mới hơn. Hãy tải lại trang, nếu vẫn không được thì cập nhật Everboard rồi nhận trong ứng dụng.',
        tooBig: 'Dữ liệu quá lớn để mở ở đây. Hãy nhờ người gửi chuyển bằng tệp.',
        broken: 'Không mở được kết quả. Hãy quét lại mã QR trên điện thoại gửi.',
        server: 'Không tải được kết quả. Hãy thử lại sau ít phút.',
        old: 'Trình duyệt này không mở được kết quả. Hãy quét lại mã QR bằng Safari hoặc Chrome.',
      },
    },
    nl: {
      brand: 'Everboard', title: 'Uitslag', loading: 'Uitslag wordt geladen', from: 'Van {name}', gamesCount: '{n} partijen',
      discipline: { '3c': 'Driebanden', '4b': '4-bal', straight: 'Libre', balkline: 'Kader', '1c': 'Bandstoten' },
      table: { large: 'Groot', medium: 'Klein' }, bank: 'losse band {n}', double: 'Koppels', side: 'Team {side}', solo: 'Alleen oefenen',
      end: { stopped: 'Eerder gestopt', timeLimit: 'Tijdslimiet', inningLimit: 'Beurtenlimiet', shootout: 'Penalty’s' },
      endAmount: { timeLimit: 'Maximaal {n} min', inningLimit: 'Maximaal {n} beurten', shootout: 'Penalty’s, ronde {n}' },
      rank: '{n}e', draw: 'Remise', suji: 'Te maken {n}', count: '{n}',
      point: ',', score: 'Car.', innings: 'Beurten', average: 'Moyenne', highrun: 'Hoogste serie', grid: 'Caramboles per beurt',
      finish: 'Alles gemaakt in {a} {a|beurt|beurten}, klaar in {b}', cushion: 'D{n}', bankShot: 'L{n}',
      noView: 'Bewaar de uitslag in Everboard om de scores te zien.',
      keepTitle: 'Bij je eigen partijen zetten', keepBody: 'Bewaar je de uitslag in Everboard, dan telt hij mee voor je moyenne en je onderlinge resultaten. Geen account nodig.',
      get: '1. Everboard downloaden', getSub: 'Sla dit over als je de app al hebt', put: '2. In Everboard bewaren', putSub: 'De app gaat open met deze uitslag',
      keepHint: 'Kom na het installeren terug naar deze pagina en tik op 2. Opent de app zonder de uitslag, werk Everboard dan bij in de store en tik opnieuw.',
      tooLong: 'Dit zijn te veel partijen om hier te bewaren. Open in Everboard Partijen → “Ontvangen” → “QR scannen” en richt de camera op de andere telefoon.',
      pc: 'Scan de QR-code met je telefoon om dit in Everboard te bewaren.',
      privacy: 'Deze uitslag is op de telefoon van de afzender versleuteld en de sleutel zit alleen in deze link. Ook de ontwikkelaar van Everboard kan de uitslag niet zien. Sluit de afzender de QR-code of zijn er 30 minuten voorbij, dan gaat de uitslag niet meer open.',
      about: 'Over Everboard', policy: 'Privacybeleid', retry: 'Opnieuw proberen',
      error: {
        none: 'Scan de QR-code op de andere telefoon opnieuw. In de link ontbreekt het deel dat de uitslag opent.',
        offline: 'Geen internetverbinding. Controleer de verbinding en probeer het opnieuw.',
        quota: 'Er zijn nu te veel mensen tegelijk bezig. Probeer het zo opnieuw of vraag de afzender om een bestand.',
        gone: 'De afzender heeft de QR-code gesloten, dus de uitslag gaat niet meer open. Vraag om de code opnieuw te tonen.',
        expired: 'Deze uitslag is verlopen of kan nu niet worden geopend. Vraag de afzender om een nieuwe QR-code.',
        tooNew: 'Deze uitslag komt uit een nieuwere versie van Everboard. Ververs de pagina. Lukt het dan nog niet, werk Everboard bij en ontvang de uitslag in de app.',
        tooBig: 'Deze uitslag is te groot om hier te openen. Vraag de afzender om een bestand.',
        broken: 'De uitslag kon niet worden geopend. Scan de QR-code op de andere telefoon opnieuw.',
        server: 'De uitslag kon niet worden opgehaald. Probeer het zo opnieuw.',
        old: 'Deze browser kan de uitslag niet openen. Scan de QR-code opnieuw met Safari of Chrome.',
      },
    },
    de: {
      brand: 'Everboard', title: 'Ergebnis', loading: 'Ergebnis wird geladen', from: 'Von {name}', gamesCount: '{n} Partien',
      discipline: { '3c': 'Dreiband', '4b': '4 Kugeln', straight: 'Freie Partie', balkline: 'Cadre', '1c': 'Einband' },
      table: { large: 'Groß', medium: 'Klein' }, bank: 'Vorbande {n}', double: 'Doppel', side: 'Team {side}', solo: 'Solotraining',
      end: { stopped: 'Vorzeitig beendet', timeLimit: 'Zeitlimit', inningLimit: 'Aufnahmebegrenzung', shootout: 'Verlängerung' },
      endAmount: { timeLimit: 'Höchstens {n} Min.', inningLimit: 'Höchstens {n} Aufnahmen', shootout: 'Verlängerung, Runde {n}' },
      rank: '{n}.', draw: 'Unentschieden', suji: 'Distanz {n}', count: '{n}',
      point: ',', score: 'Punkte', innings: 'Aufnahmen', average: 'Durchschnitt', highrun: 'Höchstserie', grid: 'Punkte je Aufnahme',
      finish: 'Distanz erreicht in {a} {a|Aufnahme|Aufnahmen}, fertig in {b}', cushion: 'D{n}', bankShot: 'V{n}',
      noView: 'Speichere das Ergebnis in Everboard, um die Punkte zu sehen.',
      keepTitle: 'Zu deinen Partien nehmen', keepBody: 'Speicherst du das Ergebnis in Everboard, zählt es für deinen Durchschnitt und deinen Direktvergleich. Ohne Konto.',
      get: '1. Everboard laden', getSub: 'Überspringe das, wenn du die App schon hast', put: '2. In Everboard speichern', putSub: 'Die App öffnet sich mit diesem Ergebnis',
      keepHint: 'Komm nach dem Installieren auf diese Seite zurück und tippe auf 2. Öffnet sich die App ohne das Ergebnis, aktualisiere Everboard im Store und tippe noch einmal.',
      tooLong: 'Das sind zu viele Partien, um sie hier zu speichern. Öffne in Everboard Partien → „Empfangen“ → „QR scannen“ und richte die Kamera auf das andere Handy.',
      pc: 'Scanne den QR-Code mit deinem Handy, um das Ergebnis in Everboard zu speichern.',
      privacy: 'Dieses Ergebnis wurde auf dem Handy des Absenders verschlüsselt, der Schlüssel steckt nur in diesem Link. Auch der Entwickler von Everboard kann es nicht sehen. Schließt der Absender den QR-Code oder sind 30 Minuten um, lässt es sich nicht mehr öffnen.',
      about: 'Über Everboard', policy: 'Datenschutzerklärung', retry: 'Erneut versuchen',
      error: {
        none: 'Scanne den QR-Code auf dem anderen Handy noch einmal. Im Link fehlt der Teil, der das Ergebnis öffnet.',
        offline: 'Keine Internetverbindung. Prüfe die Verbindung und versuche es noch einmal.',
        quota: 'Gerade nutzen das zu viele Leute. Versuche es später noch einmal oder bitte den Absender um eine Datei.',
        gone: 'Der Absender hat den QR-Code geschlossen. Deshalb lässt sich das Ergebnis nicht mehr öffnen. Bitte ihn, den Code noch einmal anzuzeigen.',
        expired: 'Dieses Ergebnis ist abgelaufen oder lässt sich gerade nicht öffnen. Bitte den Absender um einen neuen QR-Code.',
        tooNew: 'Dieses Ergebnis kommt aus einer neueren Version von Everboard. Lade die Seite neu. Geht es dann noch nicht, aktualisiere Everboard und empfange es in der App.',
        tooBig: 'Dieses Ergebnis ist zu groß, um es hier zu öffnen. Bitte den Absender um eine Datei.',
        broken: 'Das Ergebnis konnte nicht geöffnet werden. Scanne den QR-Code auf dem anderen Handy noch einmal.',
        server: 'Das Ergebnis konnte nicht geladen werden. Versuche es gleich noch einmal.',
        old: 'Dieser Browser kann das Ergebnis nicht öffnen. Scanne den QR-Code noch einmal mit Safari oder Chrome.',
      },
    },
    fr: {
      brand: 'Everboard', title: 'Résultat', loading: 'Chargement du résultat', from: 'Envoyé par {name}', gamesCount: '{n} parties',
      discipline: { '3c': '3 bandes', '4b': '4 billes', straight: 'Partie libre', balkline: 'Cadre', '1c': '1 bande' },
      table: { large: '3,10 m', medium: '2,80 m' }, bank: 'bricole {n}', double: 'Double', side: 'Équipe {side}', solo: 'Entraînement solo',
      end: { stopped: 'Arrêtée avant la fin', timeLimit: 'Limite de temps', inningLimit: 'Limite de reprises', shootout: 'Prolongation' },
      endAmount: { timeLimit: '{n} min maximum', inningLimit: '{n} reprises maximum', shootout: 'Prolongation, manche {n}' },
      rank: '{n}{n|er|e}', draw: 'Match nul', suji: 'Distance {n}', count: '{n}',
      point: ',', score: 'Points', innings: 'Reprises', average: 'Moyenne', highrun: 'Meilleure série', grid: 'Points par reprise',
      finish: 'Distance atteinte en {a} {a|reprise|reprises}, partie terminée en {b}', cushion: 'T{n}', bankShot: 'B{n}',
      noView: 'Enregistrez le résultat dans Everboard pour voir les points.',
      keepTitle: 'L’ajouter à vos parties', keepBody: 'Enregistré dans Everboard, ce résultat compte dans votre moyenne et vos face-à-face. Sans compte.',
      get: '1. Télécharger Everboard', getSub: 'Passez cette étape si vous l’avez déjà', put: '2. L’enregistrer dans Everboard', putSub: 'L’application s’ouvre avec ce résultat',
      keepHint: 'Après l’installation, revenez sur cette page et touchez 2. Si l’application s’ouvre sans le résultat, mettez Everboard à jour sur le store et touchez encore.',
      tooLong: 'Il y a trop de parties pour les enregistrer ici. Dans Everboard, ouvrez Parties → « Recevoir » → « Scanner le QR » et visez l’autre téléphone.',
      pc: 'Scannez le code QR avec votre téléphone pour l’enregistrer dans Everboard.',
      privacy: 'Ce résultat a été chiffré sur le téléphone de l’expéditeur et la clé est seulement dans ce lien. Même le développeur d’Everboard ne peut pas le voir. Quand l’expéditeur ferme le code QR ou après 30 minutes, il ne s’ouvre plus.',
      about: 'À propos d’Everboard', policy: 'Politique de confidentialité', retry: 'Réessayer',
      error: {
        none: 'Scannez à nouveau le code QR de l’autre téléphone. Il manque dans le lien la partie qui ouvre le résultat.',
        offline: 'Pas de connexion internet. Vérifiez la connexion et réessayez.',
        quota: 'Trop de personnes l’utilisent en ce moment. Réessayez dans un instant ou demandez un fichier à l’expéditeur.',
        gone: 'L’expéditeur a fermé le code QR, il ne s’ouvre donc plus. Demandez-lui de l’afficher à nouveau.',
        expired: 'Ce résultat a expiré ou ne peut pas s’ouvrir maintenant. Demandez un nouveau code QR à l’expéditeur.',
        tooNew: 'Ce résultat vient d’une version plus récente d’Everboard. Rechargez la page. Si cela ne suffit pas, mettez Everboard à jour et recevez-le dans l’application.',
        tooBig: 'Ce résultat est trop gros pour s’ouvrir ici. Demandez un fichier à l’expéditeur.',
        broken: 'Impossible d’ouvrir le résultat. Scannez à nouveau le code QR de l’autre téléphone.',
        server: 'Impossible de récupérer le résultat. Réessayez dans un instant.',
        old: 'Ce navigateur ne peut pas ouvrir le résultat. Scannez à nouveau le code QR avec Safari ou Chrome.',
      },
    },
  };
  /** 「{n}」을 채운다. 「{n|하나일 때|여럿일 때}」는 수에 맞는 말을 고른다 — 앱의 {{n|pt|pts}}와 같다. */
  const fill = (text, values = {}) => String(text).replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g,
    (m, k, one, many) => (values[k] == null ? m : one === undefined ? values[k] : Number(values[k]) === 1 ? one : many));
  /** 폰이 고른 말의 차례대로 본다. 우리가 가진 첫 말을 쓰고, 하나도 없으면 영어다. 브라우저가 아무 말도 안 하면 한국어(지금까지와 같다) */
  const languageOf = (list) => {
    const wanted = [].concat(list ?? []).filter(Boolean).map((l) => String(l).toLowerCase().split(/[-_]/)[0]);
    // Object.hasOwn은 iOS 15.3까지와 크롬 92까지에 없다 — 첫 줄에서 멈춰 빈 화면이 된다
    return wanted.length ? wanted.find((l) => Object.prototype.hasOwnProperty.call(WORDS, l)) ?? 'en' : 'ko';
  };

  /** 꼬리말의 「에버보드 알아보기」가 갈 곳. 그 말의 첫 화면이 공개돼 있으면(homes) 거기, 아니면 영어 안내, 그것도 없으면 한국어 첫 화면. */
  /** 「2026-12-19」를 그 나라 순서로 — 「19. Dez. 2026」. 한국어는 그대로다. 앱의 dateText와 같은 뜻(2026-12-26). */
  const dateOf = (date, language) => {
    const [y, m, d] = String(date ?? '').split('-').map(Number);
    if (language === 'ko' || !(y && m && d)) return String(date ?? '');
    try { return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(y, m - 1, d)); } catch { return date; }
  };
  const homeOf = (language, { homes = '', homeEn, homeKo }) => (homes.split(' ').includes(language) ? `${homeKo}${language}/` : (language !== 'ko' && homeEn) || homeKo);

  /** 판의 조건 한 줄 — 공유 이미지(GameShareCard)의 머리와 같은 차례다. */
  function gameLine(game, w) {
    const parts = [`${w.discipline[game.discipline] ?? game.discipline} · ${w.table[game.table] ?? ''}`.replace(/ · $/, '')
      + (game.bank ? ` (${fill(w.bank, { n: game.bank })})` : '')];
    if (game.doubles) parts.push(w.double);
    if (!game.doubles && game.teams.length === 1) parts.push(w.solo);
    if (w.end[game.end]) parts.push(game.amount && w.endAmount[game.end] ? fill(w.endAmount[game.end], { n: game.amount }) : w.end[game.end]);
    if (game.draw) parts.push(w.draw);
    return parts.join(' · ');
  }

  globalThis.EverboardResult = {
    VIEW_VERSION, LINK_MAX, TEXT_MAX, WORDS, PageError,
    readCode, fromBase64, toBase64Url, inflate, failureOf, docUrl, unseal, fetchPacked, readShare, appLink, deviceOf, languageOf, dateOf, homeOf, fill, gameLine,
  };
  if (typeof document === 'undefined') return;

  // ─────────────────── 화면 ───────────────────

  // 그리기도 전에 멈추면 빈 화면으로 남는다. 옛 브라우저에도 있는 것만 써서 까닭을 말한다.
  try { paint(); } catch {
    const box = document.getElementById('result');
    box.textContent = (WORDS[String(navigator.language || 'ko').slice(0, 2).toLowerCase()] || WORDS.en).error.old;
    box.setAttribute('aria-busy', 'false');
  }

  function paint() {
  const lang = languageOf(navigator.languages?.length ? navigator.languages : navigator.language);
  const w = WORDS[lang];
  document.documentElement.lang = lang;
  document.title = `${w.title} — ${w.brand}`;
  // 쪽(r.html)과 이 파일은 따로 캐시돼 하나만 새것일 수 있다 — 이름을 바꾸기 전의 것(data-home · data-policy)도 읽는다.
  const data = document.body.dataset;
  const { project, store, policyEn } = data;
  const policyKo = data.policyKo ?? data.policy;
  // 영어 방침은 공개된 뒤에만 실려 온다(site.config의 english). 그 전에는 한국어 쪽으로 간다.
  const home = homeOf(lang, { ...data, homeKo: data.homeKo ?? data.home });
  const policy = (lang !== 'ko' && policyEn) || policyKo;
  const main = document.getElementById('result');
  const device = deviceOf(navigator);

  const el = (tag, cls, text, ...children) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    node.append(...children.filter(Boolean));
    return node;
  };
  const show = (...nodes) => { main.replaceChildren(...nodes.filter(Boolean)); };
  const heading = document.getElementById('heading');
  heading.textContent = w.title;
  document.getElementById('brand').textContent = w.brand;
  document.getElementById('privacy').textContent = w.privacy;
  const about = document.getElementById('about');
  about.textContent = w.about;
  about.href = home;
  const rules = document.getElementById('policy');
  rules.textContent = w.policy;
  rules.href = policy;

  function grid(player) {
    const marks = new Map((player.marks ?? []).map(([inning, cushion, bank]) => [inning, [cushion && fill(w.cushion, { n: cushion }), bank && fill(w.bankShot, { n: bank })].filter(Boolean)]));
    const lines = Math.max(0, ...[...marks.values()].map((m) => m.length));
    const highAt = player.highrun > 0 ? player.scores.indexOf(player.highrun) : -1;
    const box = el('div', 'grid');
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', `${w.grid}: ${player.scores.join(', ')}`);
    player.scores.forEach((n, i) => {
      const cell = el('div', `cell${n > 0 ? ' scored' : ''}${i === highAt ? ' high' : ''}${player.goal === i + 1 ? ' goal' : ''}`,
        null, el('span', 'no', String(i + 1)), el('b', String(n).length > 2 ? 'long' : '', n > 0 ? String(n) : '·'));
      for (let line = 0; line < lines; line += 1) cell.append(el('i', '', marks.get(i + 1)?.[line] ?? ''));
      box.append(cell);
    });
    return box;
  }

  function playerCard(player, rank, draw) {
    const dot = el('span', 'dot');
    if (/^#[0-9a-f]{6}$/i.test(player.ball)) dot.style.backgroundColor = player.ball;
    const count = (n) => (player.count ? fill(w.count, { n }) : String(n));
    const stat = (label, value) => el('div', 'stat', null, el('span', '', label), el('b', '', value));
    return el('section', `player${rank === 1 && !draw ? ' first' : ''}`, null,
      el('div', 'name', null, dot, el('h3', '', player.name),
        player.suji ? el('span', 'suji', fill(w.suji, { n: player.suji })) : null,
        rank != null ? el('span', 'rank', fill(w.rank, { n: rank })) : null),
      el('div', 'stats', null,
        stat(w.score, `${player.score} / ${player.target}`), stat(w.innings, String(player.innings)),
        stat(w.average, count(String(player.average ?? '').replace('.', w.point))), stat(w.highrun, count(player.highrun))),
      player.total !== player.innings ? el('p', 'small', fill(w.finish, { a: player.innings, b: player.total })) : null,
      player.scores?.length ? grid(player) : null);
  }

  function gameCard(game) {
    return el('article', 'game', null,
      el('div', 'game-head', null, el('h2', '', gameLine(game, w)), el('time', '', dateOf(game.date, lang))),
      ...game.teams.flatMap((team) => [
        team.side ? el('div', 'team', null, el('b', '', fill(w.side, { side: team.side })),
          el('span', '', `${team.score} / ${team.target}`),
          team.rank != null ? el('span', 'rank', fill(w.rank, { n: team.rank })) : null) : null,
        ...team.players.map((p) => playerCard(p, team.side ? null : team.rank, game.draw)),
      ]));
  }

  /** 「내 기록으로 담기」 — 받기(스토어)와 담기(앱 열기) 두 걸음. */
  function keepBox(packed) {
    const box = el('section', 'keep', null, el('h2', '', w.keepTitle), el('p', '', w.keepBody));
    if (device === 'pc') { box.append(el('p', 'small', w.pc)); return box; }
    const get = el('a', 'button', null, el('b', '', w.get), el('span', '', w.getSub));
    get.href = store;
    box.append(get);
    const makeLink = () => appLink({ packed, stamp: Date.now().toString(36), android: device === 'android', store });
    if (!makeLink()) { box.append(el('p', 'small', w.tooLong)); return box; }
    const put = el('button', 'button main', null, el('b', '', w.put), el('span', '', w.putSub));
    put.type = 'button';
    put.addEventListener('click', () => { location.href = makeLink(); });
    box.append(put, el('p', 'small', w.keepHint));
    return box;
  }

  function render(packed) {
    const share = readShare(packed);
    const many = share.games && share.games.length > 1;
    const what = [share.title, many ? fill(w.gamesCount, { n: share.games.length }) : '', share.sender ? fill(w.from, { name: share.sender }) : '']
      .filter(Boolean).join(' · ');
    show(what ? el('p', 'what', what) : null,
      ...(share.games ? share.games.map(gameCard) : [el('article', 'game', null, el('h2', '', share.people.join(' · ')), el('p', 'small', w.noView))]),
      keepBox(packed));
    main.setAttribute('aria-busy', 'false');
  }

  function fail(code) {
    const text = el('p', 'error', w.error[code] ?? w.error.server);
    text.setAttribute('role', 'alert');
    const retry = el('button', 'button', null, el('b', '', w.retry));
    retry.type = 'button';
    retry.addEventListener('click', load);
    show(text, ['offline', 'quota', 'server', 'expired', 'tooNew'].includes(code) ? retry : null);
    main.setAttribute('aria-busy', 'false');
  }

  /*
   * 한 번 연 결과는 이 창이 열려 있는 동안 브라우저에 둔다(sessionStorage — 창을 닫으면 사라진다).
   * 앱을 까는 사이 보낸 분이 QR을 닫아도, 돌아와 새로 고쳐도 담을 수 있어야 한다. 못 두는 브라우저면 그냥 둔다.
   */
  const keep = {
    get(id) { try { const v = sessionStorage.getItem(`evb.${id}`); return v ? fromBase64(v) : null; } catch { return null; } },
    set(id, packed) { try { sessionStorage.setItem(`evb.${id}`, toBase64Url(packed)); } catch { /* 꽉 찼거나 막혔다 */ } },
  };

  async function load() {
    const code = readCode(location.hash);
    if (code.error) { fail(code.error); return; }
    if (!globalThis.crypto?.subtle || typeof TextDecoder === 'undefined') { fail('old'); return; }
    main.setAttribute('aria-busy', 'true');
    show(el('p', 'wait', w.loading));
    try {
      const saved = keep.get(code.docId);
      if (saved) { render(saved); return; }
      const packed = await fetchPacked({ project }, code, { fetch: (...a) => fetch(...a), subtle: crypto.subtle });
      render(packed);
      keep.set(code.docId, packed);
    } catch (e) {
      fail(e instanceof PageError ? e.code : 'broken');
    }
  }

  // 같은 창에서 다른 QR을 열면 # 뒤만 바뀐다 — 그때 다시 읽는다.
  window.addEventListener('hashchange', load);
  load();
  }
})();
