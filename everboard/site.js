const toggle = document.querySelector('.menu-toggle');
const nav = document.querySelector('#site-nav');
if (toggle && nav) {
  toggle.hidden = false;
  document.documentElement.classList.add('js');
  const closeMenu = () => {
    toggle.setAttribute('aria-expanded', 'false');
    nav.classList.remove('is-open');
  };
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('is-open', open);
  });
  nav.addEventListener('click', event => {
    if (event.target.closest('a')) closeMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      closeMenu();
      toggle.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('.site-header')) closeMenu();
  });
  matchMedia('(min-width: 801px)').addEventListener('change', closeMenu);
}

/**
 * 접어 둔 설명 펼치기 (2026-12-24).
 * 앱과 자주 묻는 질문은 guide.html#members처럼 접힌 설명을 바로 가리킨다. 그 자리로 갔는데 닫혀 있으면 길을 잃은 것이라 펼쳐 보인다.
 */
const topics = [...document.querySelectorAll('details.topic')];
const openTopic = (id) => {
  const target = id ? document.getElementById(id) : null;
  const box = target?.closest('details.topic');
  if (!box) return;
  box.open = true;
  target.scrollIntoView({ behavior: 'instant' });
};
if (topics.length) {
  const fromHash = () => openTopic(decodeURIComponent(location.hash.slice(1)));
  addEventListener('hashchange', fromHash);
  fromHash();
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href*="#"]');
    if (link && link.pathname === location.pathname && link.hash === location.hash) openTopic(decodeURIComponent(link.hash.slice(1)));
  });
  const all = document.querySelector('.open-all');
  if (all) {
    all.hidden = false;
    all.addEventListener('click', () => {
      const open = topics.some(t => !t.open);
      topics.forEach(t => { t.open = open; });
      all.textContent = open ? '모두 접기' : '모두 펼치기';
    });
  }
  addEventListener('beforeprint', () => topics.forEach(t => { t.open = true; }));
}

/**
 * 카톡 파일 여는 법 — 지금 쓰는 폰의 순서만 먼저 보인다 (2026-12-24). 자바스크립트가 꺼져 있으면 둘 다 보인다.
 * #android·#iphone 주소로 오면 그쪽을 연다.
 */
const phones = document.querySelector('[data-phones]');
if (phones) {
  const buttons = [...phones.querySelectorAll('[data-phone]')];
  const parts = [...phones.querySelectorAll('[data-for]')];
  const show = (os) => {
    parts.forEach(p => { p.hidden = p.dataset.for !== os; });
    buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.phone === os)));
  };
  const byHash = () => ({ '#android': 'android', '#iphone': 'ios' })[location.hash];
  phones.querySelectorAll('.phones-ask,.phones-pick').forEach(el => { el.hidden = false; });
  buttons.forEach(b => b.addEventListener('click', () => show(b.dataset.phone)));
  show(byHash() ?? (document.documentElement.dataset.os === 'ios' ? 'ios' : 'android'));
  const go = () => { const os = byHash(); if (os) { show(os); document.querySelector(location.hash).scrollIntoView({ behavior: 'instant' }); } };
  addEventListener('hashchange', go);
  document.addEventListener('click', (event) => { if (event.target.closest('a[href="#iphone"],a[href="#android"]')) setTimeout(go); });
  if (byHash()) go();
}

document.querySelectorAll('[data-copy]').forEach((button) => {
  if (!navigator.clipboard) return;
  button.hidden = false;
  button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(button.dataset.copy); button.textContent = '복사했습니다. 단톡방에 붙여 넣으세요'; } catch { button.textContent = '복사하지 못했습니다. 위 주소를 길게 눌러 복사하세요'; }
  });
});

// 핸디 어림: 에버리지 × 이닝 (표와 같은 셈, scripts/answers.mjs)
const hdCalc = document.querySelector('#hd-calc');
if (hdCalc) {
  const update = () => {
    const avg = Number(hdCalc.elements.avg.value);
    const ok = hdCalc.elements.avg.value !== '' && Number.isFinite(avg) && avg > 0;
    hdCalc.elements.result.value = ok ? `${Math.round(avg * Number(hdCalc.elements.innings.value))}점` : '-';
  };
  hdCalc.addEventListener('input', update);
  hdCalc.addEventListener('submit', event => event.preventDefault());
}

const calc = document.querySelector('#avg-calc');
if (calc) {
  // 앱과 같은 셈이다: 3쿠션은 소수 셋째 자리, 4구는 10점을 1개로 세어 소수 둘째 자리.
  const update = () => {
    const score = Number(calc.elements.score.value);
    const innings = Number(calc.elements.innings.value);
    const valid = Number.isFinite(score) && score >= 0 && innings > 0;
    const fourBall = calc.elements.kind.value === '4b';
    calc.elements.result.value = !valid ? '-'
      : fourBall ? `${(Math.round(score / innings / 10 * 100) / 100).toFixed(2)}개`
      : (Math.round(score / innings * 1000) / 1000).toFixed(3);
  };
  calc.addEventListener('input', update);
  calc.addEventListener('submit', event => event.preventDefault());
}
