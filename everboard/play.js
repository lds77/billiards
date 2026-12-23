/* 눌러 보는 연습 점수판 (2026-12-24)
 *
 * 앱의 2인 점수판과 손짓이 같다 — 차례인 칸을 누르면 1점, 다른 칸이나 「턴 넘기기」는 차례와 이닝, 「되돌리기」는 방금 한 것.
 * 설명을 읽지 않아도 네 번 누르면 쓰는 법을 알게 하려고 만들었다.
 *
 * ★ 규칙은 앱의 src/utils/scoreCore.js를 5점 내기에 필요한 만큼만 옮긴 것이다.
 *   같은 답이 나오는지는 scripts/check-play.mjs가 앱의 실제 규칙과 맞대 본다. 여기를 고쳤으면 그것을 돌릴 것.
 */
(() => {
  const GOAL = 5;

  /** 's' 득점 · 'p' 턴 넘기기 · 'u' 되돌리기. 원장을 처음부터 다시 돌려 지금 상태를 낸다(앱과 같은 방식). */
  function replay(events) {
    const live = [];
    for (const e of events) {
      if (e === 'u') live.pop();
      else live.push(e);
    }
    const players = [0, 1].map(() => ({ score: 0, run: 0, innings: [] }));
    let turn = 0;
    let over = false;
    for (const e of live) {
      if (over) break;
      const me = players[turn];
      if (e === 's') {
        me.score += 1;
        me.run += 1;
        // 목표에 닿은 이닝도 1이닝이다. 빼면 에버리지가 부풀려진다.
        if (me.score >= GOAL) { me.innings.push(me.run); me.run = 0; over = true; }
      } else {
        me.innings.push(me.run);
        me.run = 0;
        turn = 1 - turn;
      }
    }
    return {
      turn, over, canUndo: live.length > 0,
      inning: over ? Math.max(...players.map(p => p.innings.length)) : players[1].innings.length + 1,
      players: players.map((p, i) => {
        const done = p.innings.reduce((a, b) => a + b, 0);
        return {
          score: p.score, left: GOAL - p.score, run: p.run, innings: p.innings,
          // 치는 동안에는 끝난 이닝까지로 낸다 — 앱의 점수판 AVG와 같다.
          average: p.innings.length ? done / p.innings.length : 0,
          high: Math.max(0, p.run, ...p.innings),
          win: over && i === turn,
        };
      }),
    };
  }

  globalThis.EverboardPlay = { GOAL, replay };
  if (typeof document === 'undefined') return;

  const NAME = ['나', '상대'];
  const CELL = ['노란 칸', '흰 칸'];
  const avgText = (value, four) => four ? `${(Math.round(value * 100) / 100).toFixed(2)}개` : (Math.round(value * 1000) / 1000).toFixed(3);
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  document.querySelectorAll('[data-play]').forEach((root) => {
    const $ = (selector) => root.querySelector(selector);
    const panels = [...root.querySelectorAll('[data-panel]')];
    const board = $('.play-board');
    const say = $('.play-say');
    const badge = $('.play-badge');
    const result = $('.play-result');
    const finish = $('.play-finish');
    const kinds = [...root.querySelectorAll('[data-kind]')];
    let events = [];
    let four = false;
    let auto = 0;
    const learned = { s: false, p: false, u: false };

    const stopAuto = () => { clearTimeout(auto); auto = 0; root.classList.remove('is-auto'); };

    /** 지금 무엇을 눌러 볼 차례인가. 순서를 안 지켜도 되고, 이미 해 본 손짓은 다시 시키지 않는다. */
    function lesson(state) {
      const mine = CELL[state.turn];
      const other = CELL[1 - state.turn];
      if (state.over) return { step: '끝', text: '경기 끝! 앱은 방금 그 판을 <b>이렇게 남깁니다.</b>' };
      if (auto) return { step: '…', text: '대신 치고 있습니다. 점수와 이닝이 쌓이는 것을 보세요.' };
      if (!learned.s) return { step: '1', at: panels[state.turn], text: `<b>${mine}</b>을 눌러 보세요. 한 번 누르면 1점입니다.` };
      if (!learned.p) return { step: '2', at: panels[1 - state.turn], text: `못 맞혔을 때는 <b>${other}</b>을 누르세요. 차례가 넘어갑니다.` };
      if (!learned.u) return { step: '3', at: $('.play-undo'), text: '이닝도 저절로 셉니다. 잘못 눌렀으면 <b>되돌리기</b>를 누르세요.' };
      return { step: '4', text: four
        ? '4구는 <b>수지를 10으로 나눠</b> 셉니다. 수지 50은 5점, 채우면 끝입니다.'
        : '이게 전부입니다. <b>5점</b>을 먼저 채우면 끝 — 계속 쳐 보세요.' };
    }

    function draw(pressed) {
      const state = replay(events);
      const now = lesson(state);
      badge.textContent = now.step;
      if (say.innerHTML !== now.text) say.innerHTML = now.text;
      root.querySelectorAll('.is-hint').forEach(el => el.classList.remove('is-hint'));
      now.at?.classList.add('is-hint');
      finish.hidden = state.over || Boolean(auto) || !(learned.s && learned.p && learned.u);
      $('.play-inning b').textContent = state.inning;
      $('.play-inning span').textContent = four ? '4구 · 이닝' : '이닝';
      $('.play-undo').disabled = !state.canUndo;
      panels.forEach((el, i) => {
        const p = state.players[i];
        const up = !state.over && state.turn === i;
        el.classList.toggle('is-turn', up);
        el.querySelector('.pp-goal').textContent = four ? `수지 ${GOAL * 10}` : `목표 ${GOAL}`;
        el.querySelector('.pp-sub').textContent = `AVG ${avgText(p.average, four)} · HR ${p.high}${four ? '개' : ''}`;
        el.querySelector('.pp-left').innerHTML = `남은 점수 ${p.left}${p.run && up ? `<small>이번 이닝 ${p.run}</small>` : ''}`;
        const score = el.querySelector('.pp-score');
        if (score.textContent !== String(p.score)) {
          score.textContent = p.score;
          if (pressed) { score.classList.remove('is-pop'); void score.offsetWidth; score.classList.add('is-pop'); }
        }
        el.setAttribute('aria-label', `${CELL[i]}. ${NAME[i]} ${p.score}점, 남은 점수 ${p.left}. ${up ? '지금 차례, 누르면 1점' : '누르면 차례가 넘어갑니다'}`);
      });
      board.hidden = state.over;
      result.hidden = !state.over;
      if (state.over) drawResult(state);
    }

    function drawResult(state) {
      const order = state.players.map((p, i) => ({ ...p, i })).sort((a, b) => Number(b.win) - Number(a.win));
      $('.play-cards').innerHTML = order.map((p, rank) => {
        const best = Math.max(...p.innings, 0);
        const cells = p.innings.map((n, k) => `<li class="${n ? 'has' : ''}${n && n === best ? ' best' : ''}"><i>${k + 1}</i><b>${n || '·'}</b></li>`).join('');
        return `<section class="play-card${rank === 0 ? ' win' : ''}"><div class="play-name"><span class="dot dot-${p.i}"></span>${NAME[p.i]}${four ? `<small>수지 ${GOAL * 10}</small>` : ''}<em>${rank + 1}위</em></div>`
          + `<dl><div><dt>득점</dt><dd>${p.score} / ${GOAL}</dd></div><div><dt>이닝</dt><dd>${p.innings.length}</dd></div><div><dt>AVG</dt><dd>${avgText(p.average, four)}</dd></div><div><dt>HR</dt><dd>${p.high}${four ? '개' : ''}</dd></div></dl>`
          + `<ol aria-label="${NAME[p.i]} 이닝별 득점">${cells}</ol></section>`;
      }).join('');
      const win = order[0];
      $('.play-words').innerHTML = `<b>에버리지(AVG)</b>는 득점 ÷ 이닝입니다. ${win.score}점 ÷ ${win.innings.length}이닝 = ${avgText(win.average, four)}. <b>하이런(HR)</b>은 한 이닝에 가장 많이 낸 점수입니다.`;
    }

    function press(kind) {
      const before = replay(events);
      if (before.over && kind !== 'u') return;
      if (kind === 'u' && !before.canUndo) return;
      events = [...events, kind];
      learned[kind] = true;
      draw(true);
    }

    panels.forEach((el, i) => el.addEventListener('click', () => {
      if (auto) return;
      press(replay(events).turn === i ? 's' : 'p');
    }));
    $('.play-pass').addEventListener('click', () => { if (!auto) press('p'); });
    $('.play-undo').addEventListener('click', () => { if (!auto) press('u'); });
    $('.play-back').addEventListener('click', () => { press('u'); });
    $('.play-again').addEventListener('click', () => { stopAuto(); events = []; draw(); });

    /** 나머지를 대신 친다 — 끝까지 안 쳐도 「무엇이 남는지」를 보게. */
    finish.addEventListener('click', () => {
      let left = 40;
      const step = () => {
        const state = replay(events);
        if (state.over) { stopAuto(); draw(); return; }
        left -= 1;
        events = [...events, Math.random() < (left > 14 ? 0.46 : 0.8) ? 's' : 'p'];
        if (calm.matches) { step(); return; }
        draw(true);
        auto = setTimeout(step, 230);
      };
      root.classList.add('is-auto');
      auto = 1;
      step();
    });

    kinds.forEach((el) => el.addEventListener('click', () => {
      stopAuto();
      four = el.dataset.kind === '4b';
      kinds.forEach(k => k.setAttribute('aria-pressed', String(k === el)));
      events = [];
      draw();
    }));

    draw();
  });
})();
