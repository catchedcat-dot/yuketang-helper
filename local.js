(() => {
  'use strict';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.style.cssText = 'position:fixed;bottom:150px;left:16px;z-index:99999;padding:8px 12px;border-radius:6px;cursor:pointer';
  toggle.hidden = true;
  document.body.append(toggle);
  const key = 'ykt-local-fill-enabled';
  let enabled = sessionStorage.getItem(key) === '1';
  let previous;
  let generation = 0;
  const clean = text => text.replace(/\s/g, '');
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const status = text => {
    const label = enabled ? '暂停本地填写 · ' + text : '开启本地填写';
    if (toggle.textContent !== label) toggle.textContent = label;
  };
  let reason;
  function unmatched(message) {
    reason = message;
    return null;
  }

  function current() {
    if (!/\/exercise\//.test(location.pathname)) return unmatched('请打开作业页');
    const frame = [...document.querySelectorAll('iframe[src*="/iframe-exercise/"]')].find(visible);
    if (!frame) return unmatched('未找到作业窗口');
    const doc = frame.contentDocument;
    if (!doc) return unmatched('无法读取作业窗口');
    // The numbered navigation tiles also use .subject-item.
    const cards = [...doc.querySelectorAll('.problem-box .container-problem .subject-item:not(.J_order)')].filter(visible);
    if (cards.length !== 1) return unmatched('答题区题卡数 ' + cards.length);
    const card = cards[0];
    const match = card.innerText.trim().match(/^(\d+)\s*[.．、]\s*(填空题|单选题|多选题|判断题)/);
    const total = card.closest('.problem-box').innerText.match(/\d+\s*\/\s*(\d+)\s*题/);
    if (!match) return unmatched('未识别题号或题型');
    if (!total) return unmatched('未识别总题数');
    const lines = document.body.innerText.split('\n').map(clean);
    const courses = Object.keys(localCourseAnswers).filter(name => lines.some(line =>
      line === name || line.endsWith('-' + name)));
    if (courses.length !== 1) return unmatched('课程匹配数 ' + courses.length);
    const course = courses[0];
    const titles = [clean(doc.title), ...lines.filter(line => line.startsWith('考核截止时间')).map(line => lines[lines.indexOf(line)-1] || '')];
    const matches = Object.entries(localCourseAnswers[course]).filter(([title, list]) =>
      list.length === Number(total[1]) && titles.some(t => t === clean(title) || t.endsWith('--' + clean(title))));
    if (matches.length !== 1) return unmatched(course + ' · 作业名或总题数不符（' + total[1] + '题）');
    const [title, list] = matches[0];
    const answer = list[Number(match[1])-1];
    if (!answer) return unmatched('未收录第' + match[1] + '题');
    const blank = match[2] === '填空题';
    const selector = blank ? 'input[placeholder="输入答案"]' : 'label';
    const controls = [...card.querySelectorAll(selector)].filter(visible);
    return { id: [location.pathname, course, title, match[0]].join('|'), card, controls, answer, blank, type: match[2], number: match[1] };
  }

  function same(a, b) {
    return a && b && a.id === b.id && a.card === b.card && a.controls.length === b.controls.length &&
      a.controls.every((el, i) => el === b.controls[i]);
  }

  function judgmentLabel(label) {
    const value = label.querySelector('input[type=radio]')?.value;
    if (value === 'true') return '正确';
    if (value === 'false') return '错误';
    return label.innerText.match(/正确|错误/)?.[0];
  }

  // Keep one draft per visit, even if sending or clearing empties the editor.
  let forumPath = '';
  let forumDone = false;
  let forumReadyAt = 0;
  function fillForum() {
    if (forumPath !== location.pathname) {
      forumPath = location.pathname;
      forumDone = false;
      forumReadyAt = Date.now() + 600;
      status('等讨论区加载');
    }
    if (forumDone || Date.now() < forumReadyAt) return;
    const editors = [...document.querySelectorAll('.module-forum .forum-publish textarea')].filter(visible);
    if (editors.length !== 1) return status('等待讨论输入框');
    const editor = editors[0];
    if (editor.disabled || editor.readOnly) return status('讨论暂不可填写');
    if (editor.value) {
      forumDone = true;
      return status('保留已有发言');
    }
    const replies = editor.closest('.module-forum').querySelectorAll(
      '.forum-content .forum-item .publish-forum-topic .comment-text'
    );
    const texts = [...replies].filter(visible).map(el => el.innerText.trim())
      .filter(text => text && (editor.maxLength < 0 || text.length <= editor.maxLength));
    if (!texts.length) return status('等待可用回复');
    const text = texts[Math.floor(Math.random() * texts.length)];
    forumDone = true;
    editor.value = text;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    status(editor.value === text ? '已填入一条讨论回复' : '请核对讨论输入框');
  }

  async function write(q, token) {
    const { controls, answer, blank, type } = q;
    if (!controls.length) return status('无可填写项');
    let targets;
    if (blank) {
      if (controls.length !== answer.length) return status('空格数不符');
      if (controls.some((el,i) => el.disabled || el.readOnly || (el.value && el.value !== answer[i]))) return status('保留已有答案');
      targets = controls;
    } else {
      const labels = controls.map(el => {
        const text = el.innerText.trim();
        if (type === '判断题') return judgmentLabel(el);
        return text.match(/^[A-H]/)?.[0];
      });
      const wanted = type === '判断题' ? answer : [...answer[0]];
      if (answer.length !== 1 || !labels.every(Boolean) || new Set(labels).size !== labels.length ||
          !wanted.every(v => labels.includes(v)) || (type !== '多选题' && wanted.length !== 1)) return status('请手动核对选项');
      if (controls.some(el => el.querySelector('input:checked, input:disabled') || el.matches('.is-checked,[aria-checked=true]'))) return status('保留已有选择');
      targets = wanted.map(v => controls[labels.indexOf(v)]);
    }
    for (const [i, el] of targets.entries()) {
      if (i) await new Promise(resolve => setTimeout(resolve, 60));
      if (!enabled || generation !== token || !same(q, current())) return;
      if (blank) {
        if (el.value === answer[i]) continue;
        if (el.value || el.disabled || el.readOnly) return status('保留已有答案');
        const win = el.ownerDocument.defaultView;
        const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set;
        setter.call(el, answer[i]);
        for (const name of ['input','change']) el.dispatchEvent(new win.Event(name, {bubbles:true}));
      } else {
        if (!el.querySelector('input[type=radio],input[type=checkbox]')) return status('请手动选择');
        el.click();
      }
    }
    if (token !== generation) return;
    const complete = blank ? controls.every((el,i) => el.value === answer[i]) :
      targets.every(el => el.querySelector('input:checked') || el.matches('.is-checked,[aria-checked=true]'));
    status(complete ? '第' + q.number + '题已填' : '请核对答案');
  }

  function scan() {
    const forum = /\/forum\//.test(location.pathname);
    toggle.hidden = !forum && !/\/exercise\//.test(location.pathname);
    if (forum && enabled) {
      if (previous) generation++;
      previous = null;
      fillForum();
      return;
    }
    forumPath = '';
    const q = enabled && !toggle.hidden ? current() : null;
    if (!q) {
      if (previous) generation++;
      previous = null;
      status(reason || '等待打开作业');
      return;
    }
    if (same(previous, q)) return;
    previous = q;
    const token = ++generation;
    status('核对第' + q.number + '题');
    setTimeout(() => {
      if (enabled && token === generation && same(q, current())) {
        write(q, token).catch(() => status('请手动核对'));
      }
    }, 250);
  }
  toggle.onclick = () => {
    enabled = !enabled;
    sessionStorage.setItem(key, enabled ? '1' : '0');
    generation++;
    previous = null;
    scan();
  };
  scan();
  setInterval(scan, 350);
})();
