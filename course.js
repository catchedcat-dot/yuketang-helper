// ==UserScript==
// @name         雨课堂 AI 学堂视频连播
// @namespace    local.yuketang.study
// @version      1.19.0
// @description  从当前视频开始，按目录连播视频，支持章节习题生成与填写。
// @match        https://www.yuketang.cn/ai-workspace/*
// @match        https://www.yuketang.cn/v2/web/cloud/student/exercise/*
// @match        https://yuketang.cn/ai-workspace/*
// @grant        none
// @noframes
// ==/UserScript==
(() => {
  'use strict';
  let running = false;
  let player = null;
  let active = null;
  let switching = false;
  let deadline = 0;
  let nextRow = null;
  const button = document.createElement('button');
  button.type = 'button';
  button.style.cssText = 'position:fixed;bottom:16px;left:16px;z-index:99999;padding:8px 14px;border-radius:6px;cursor:pointer';
  button.textContent = '开始视频连播';
  document.body.append(button);

  const homework = button.cloneNode(false);
  homework.style.bottom = '60px';
  homework.textContent = '填写本页作业';
  document.body.append(homework);

  const auto = homework.cloneNode(false);
  auto.style.bottom = '104px';
  auto.textContent = '开启连续填写';
  document.body.append(auto);
  let settings;
  let continuous = false;
  let pendingPage = '';
  let stableSince = 0;
  const processed = new Set();

  function resetAuto() {
    continuous = false;
    settings = null;
    pendingPage = '';
    processed.clear();
    auto.textContent = '开启连续填写';
  }

  const questionSelector = '[data-question-id], [data-problem-id], .question-item, .problem-item, .subject-item, .problem, .questionItem, fieldset';
  const visible = node => node.getClientRects().length > 0;

  function homeworkDocuments(doc = document) {
    const docs = [doc];
    for (const frame of doc.querySelectorAll('iframe')) {
      const child = frame.contentDocument;
      if (child && visible(frame)) docs.push(...homeworkDocuments(child));
    }
    return docs;
  }

  function isHomework() {
    const tags = [...document.querySelectorAll('.leaf-item.is-active .leaf-item-tag, .unit-tag')]
      .filter(visible).map(el => el.textContent.trim());
    if (tags.some(tag => /考试/.test(tag))) return false;
    if (tags.some(tag => /作业|习题|练习/.test(tag))) return true;
    return /\/(homework|exercise|assignment|practice)(?:\/|$)/i.test(location.pathname);
  }

  function choiceType(el) {
    if (el.matches('.el-checkbox, .el-checkbox__label')) return 'checkbox';
    if (el.matches('.el-radio, .el-radio__label')) return 'radio';
    return el.getAttribute('role') || el.type;
  }

  function selected(el) {
    return el.checked === true || el.getAttribute('aria-checked') === 'true' || !!el.closest('.is-checked');
  }

  function readQuestions() {
    return homeworkDocuments().flatMap(doc => {
      const primary = [...doc.querySelectorAll('.subject-item.J_order')].filter(visible);
      const cards = primary.length ? primary : [...doc.querySelectorAll(questionSelector)].filter(visible);
      return cards.filter(card => !cards.some(other => other !== card && card.contains(other))).map(card => {
        let choices = [...card.querySelectorAll('input[type=radio], input[type=checkbox], [role=radio], [role=checkbox]')]
          .filter(el => !el.matches(':disabled, [aria-disabled=true]') &&
            (!el.hasAttribute('role') || !el.querySelector('input[type=radio], input[type=checkbox]')));
        if (!choices.length) {
          choices = [...card.querySelectorAll('.el-radio__label, .el-checkbox__label')]
            .filter(el => visible(el) && !el.closest('.is-disabled'));
        }
        const fields = [...card.querySelectorAll('textarea, input[type=text], input:not([type])')]
          .filter(el => visible(el) && !el.disabled && !el.readOnly);
        const controls = choices.length ? choices : fields;
        const labels = choices.map(el => (el.getAttribute('aria-label') || el.labels?.[0]?.innerText ||
          el.closest('label, .el-radio, .el-checkbox, [role=radio], [role=checkbox]')?.innerText || el.innerText || el.parentElement.innerText).trim());
        return { card, controls, prompt: (card.querySelector('.question-box .content, .item-body .content, .content')?.innerText || card.innerText).trim(), labels, type: controls.length && choiceType(controls[0]) };
      });
    });
  }

  function configure() {
    const url = prompt('输入你信任的模型接口完整 HTTPS 地址。确认后会向该地址发送本页题目和选项。');
    if (!url) return;
    try {
      if (new URL(url).protocol !== 'https:') throw Error();
    } catch { return alert('需要有效的 HTTPS 地址。'); }
    const model = prompt('输入接口支持的模型名称');
    if (!model) return;
    const token = prompt('输入该接口的 API 密钥（仅保存在本页内存中，免密接口留空）');
    if (token === null) return;
    return {url, model, token};
  }

  auto.onclick = () => {
    if (continuous) return resetAuto();
    settings = configure();
    if (!settings) return;
    continuous = true;
    auto.textContent = '关闭连续填写';
  };

  function pageKey(questions) {
    return JSON.stringify([location.pathname, new URLSearchParams(location.search).get('node_id'),
      questions.map(q => [q.prompt, q.labels, q.type, q.controls.length])]);
  }

  function tickHomework() {
    if (!continuous || homework.hidden || homework.disabled) return;
    const questions = readQuestions();
    if (!questions.length) return;
    const key = pageKey(questions);
    if (key !== pendingPage) {
      pendingPage = key;
      stableSince = Date.now();
      return;
    }
    if (Date.now() - stableSince < 1500 || processed.has(key)) return;
    processed.add(key);
    if (questions.some(q => q.controls.some(c => q.labels.length ? selected(c) : c.value.trim()))) {
      homework.textContent = '已有答案 · 手动重新填写';
      return;
    }
    fillPage(questions, settings);
  }

  homework.onclick = () => fillPage(readQuestions(), settings);

  async function fillPage(questions, config) {
    if (!questions.length || questions.some(q => !q.prompt || !q.controls.length || q.labels.some(label => !label))) {
      return alert('未能识别本页题目或选项。请等待加载后重试。');
    }
    const chosen = config || configure();
    if (!chosen) return;
    const {url, model, token} = chosen;
    homework.disabled = true;
    homework.textContent = '正在生成答案…';
    const startUrl = location.href;
    try {
      const payload = questions.map(q => ({ question: q.prompt, options: q.labels, type: q.type, fields: q.controls.length }));
      const response = await fetch(url, {
        method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(120000),
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: JSON.stringify({ model, messages: [
          { role: 'system', content: '解答下列作业。只输出JSON二维数组，每题一个数组。radio和checkbox返回从1开始的选项序号，其他题按输入框顺序返回字符串。' },
          { role: 'user', content: JSON.stringify(payload) }
        ] })
      });
      if (!response.ok) throw Error('模型接口返回 ' + response.status);
      const result = await response.json();
      const answers = JSON.parse(result.choices[0].message.content.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
      if (config && (!continuous || config !== settings)) return;
      const current = readQuestions();
      if (location.href !== startUrl || current.length !== questions.length || current.some((q,i) => q.prompt !== questions[i].prompt || q.controls.length !== questions[i].controls.length || q.controls.some((c,j) => c !== questions[i].controls[j]))) throw Error('题目发生变化，请重新生成');
      if (!Array.isArray(answers) || answers.length !== questions.length || questions.some((q,i) => {
        const a = answers[i];
        if (!Array.isArray(a) || !a.length) return true;
        if (q.labels.length) return (q.type === 'radio' && a.length !== 1) || a.some(n => !Number.isInteger(n) || n < 1 || n > q.controls.length);
        return a.length !== q.controls.length || a.some(value => typeof value !== 'string');
      })) throw Error('模型返回的答案与题型不匹配');
      questions.forEach((q,i) => q.controls.forEach((input,j) => {
        if (q.labels.length) {
          const checked = answers[i].includes(j + 1);
          if (selected(input) !== checked && (checked || q.type === 'checkbox')) input.click();
        } else {
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, answers[i][j]);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }));
      homework.textContent = '已填写 ' + questions.length + ' 题 · 点击重填';
    } catch (error) { resetAuto(); homework.textContent = '重新填写本页'; alert('填写中止：' + error.message); }
    finally { homework.disabled = false; }
  };

  let resumeTimer;
  let recentResumes = [];
  let lastInput = -Infinity;

  for (const name of ['pointerdown', 'keydown']) {
    document.addEventListener(name, event => {
      if (!event.isTrusted) return;
      lastInput = performance.now();
      clearTimeout(resumeTimer);
    }, true);
  }

  function canResume(video) {
    return running && !switching && video === player && video.isConnected && videoRoute() &&
      video.paused && !video.ended && !video.seeking && !video.error &&
      (document.hidden || !document.hasFocus() || document.pictureInPictureElement === video ||
        window.innerWidth <= 1000 || window.innerHeight <= 650);
  }

  document.addEventListener('pause', ({target: video}) => {
    clearTimeout(resumeTimer);
    if (!canResume(video) || performance.now() - lastInput < 900) return;
    const source = video.currentSrc;
    const page = location.href;
    resumeTimer = setTimeout(() => {
      if (!canResume(video) || source !== video.currentSrc || page !== location.href) return;
      const now = performance.now();
      recentResumes = recentResumes.filter(time => now - time < 15000);
      if (recentResumes.length >= 3) return stop('视频反复暂停 · 点击恢复连播');
      recentResumes.push(now);
      video.play().catch(() => {
        if (running && player === video && video.paused) stop('恢复受阻 · 点击恢复连播');
      });
    }, 750);
  }, true);

  const tabAudioAvailable = !!globalThis.chrome?.runtime?.id && !!globalThis.chrome.runtime.connect;
  let audioPort;
  let nextAudioCheck = 0;
  let tabSilent = false;
  function connectTabAudio() {
    if (!tabAudioAvailable || audioPort) return;
    const port = chrome.runtime.connect({name: 'course-audio'});
    audioPort = port;
    port.onMessage.addListener(message => { if (audioPort === port) tabSilent = message.muted === true; });
    port.onDisconnect.addListener(() => {
      if (audioPort === port) { audioPort = null; tabSilent = false; }
    });
  }

  // Keep the original menu available when the player rejects an automatic selection.
  const speedStyle = document.createElement('style');
  speedStyle.textContent = '[data-course-speed-open] xt-speedlist { display:block !important; visibility:visible !important; opacity:1 !important; }';
  document.head.append(speedStyle);
  let heldMenu;
  function holdSpeedMenu(menu) {
    if (heldMenu === menu) return;
    heldMenu?.removeAttribute('data-course-speed-open');
    heldMenu = menu;
    menu?.setAttribute('data-course-speed-open', '');
  }

  function stop(label) {
    holdSpeedMenu(null);
    audioPort?.disconnect();
    audioPort = null;
    tabSilent = false;
    clearTimeout(resumeTimer);
    recentResumes = [];
    running = false;
    switching = false;
    player = active = null;
    button.textContent = label;
  }
  const nativeSettings = new WeakMap();

  const targetRate = /^2(?:\.0+)?\s*[x×倍]$/i;
  const rateLabel = /^\d(?:\.\d+)?\s*[x×倍]$/i;
  const menuSelector = 'xt-speedbutton, .xt_video_player_speed';
  const listSelector = 'li, [role=option], [role=menuitem], xt-speedlist, [class*=speed_list], [class*=speed-list]';

  function playerControls(video) {
    for (let root = video.parentElement; root && root !== video.ownerDocument.body; root = root.parentElement) {
      const menu = root.querySelector(menuSelector);
      if (menu) return { root, menu };
      const labels = [...root.querySelectorAll('span, button, [role=button], div')];
      const trigger = labels.find(el => !el.children.length && visible(el) &&
        !el.closest(listSelector) && rateLabel.test(el.textContent.trim()));
      if (trigger) return { root, menu: trigger.parentElement, trigger };
    }
    return {};
  }

  // Remember the option actually used in this tab, including menus mounted outside the player.
  let lastManualTarget = '尚未记录';
  let lastAutoTarget = '尚未记录';
  function describeOption(el) {
    return [el.localName, el.classList.value, el.getAttribute('data-speed'), el.getAttribute('role')].filter(Boolean).join(' ');
  }
  const diagnosticButton = button.cloneNode(false);
  diagnosticButton.style.bottom = '60px';
  diagnosticButton.textContent = '播放器诊断';
  document.body.append(diagnosticButton);
  const diagnostics = document.createElement('pre');
  diagnostics.style.cssText = 'position:fixed;bottom:96px;left:16px;z-index:99999;background:white;color:black;padding:12px;max-width:85vw;white-space:pre-wrap;user-select:text';
  diagnostics.hidden = true;
  document.body.append(diagnostics);
  function showDiagnostics(event) {
    event.preventDefault();
    const video = courseVideo();
    const state = video && nativeSettings.get(video);
    const report = ['版本 1.19.0', '自动目标 ' + lastAutoTarget, '手动目标 ' + lastManualTarget,
      '媒体 ' + (video?.playbackRate || '?'), '控制栏 ' + (state?.display?.textContent.trim() || '?'),
      '运行方式 ' + (tabAudioAvailable ? '扩展' : '用户脚本'), '标签页静音确认 ' + tabSilent].join('\n');
    diagnostics.textContent = report;
    diagnostics.hidden = false;
  }
  button.addEventListener('contextmenu', showDiagnostics);
  diagnosticButton.onclick = event => {
    if (diagnostics.hidden) showDiagnostics(event);
    else diagnostics.hidden = true;
  };
  const optionKey = 'yuketang.study.doubleSpeedOption';
  document.addEventListener('click', event => {
    if (!event.isTrusted || !videoRoute()) return;
    const path = event.composedPath();
    const text = path.find(el => el.nodeType === 1 && targetRate.test(el.textContent.trim()));
    if (!text) return;
    const item = targetRate.test(event.target.textContent.trim()) ? event.target : text;
    if (item === nativeSettings.get(courseVideo())?.display) return;
    lastManualTarget = describeOption(event.target);
    const parts = [];
    for (let node = item; node && node !== document.body; node = node.parentElement) {
      let part = node.localName;
      if (!part) return;
      const siblings = node.parentElement ? [...node.parentElement.children].filter(el => el.localName === part) : [];
      if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
      parts.unshift(part);
    }
    try { sessionStorage.setItem(optionKey, 'body > ' + parts.join(' > ')); } catch {}
  }, true);

  function rememberedOption(doc) {
    try {
      const selector = sessionStorage.getItem(optionKey);
      const el = selector && doc.querySelector(selector);
      return el && targetRate.test(el.textContent.trim()) ? el : null;
    } catch { return null; }
  }

  function clickSpeed(menu, trigger, root, state) {
    const win = menu.ownerDocument.defaultView;
    const anchor = trigger || menu.querySelector('xt-speedvalue') || menu;
    if (!state.opened) {
      state.opened = true;
      anchor.click();
      state.status = '已点击倍速按钮，等待菜单展开';
      return false;
    }
    const findOption = scope => [...scope.querySelectorAll('*')].find(el =>
      el !== anchor && !el.children.length && (targetRate.test(el.textContent.trim()) ||
        (el.closest(listSelector) && /^2(?:\.0+)?$/.test(el.textContent.trim()))));
    const remembered = rememberedOption(menu.ownerDocument);
    let option = (remembered !== anchor && remembered !== state.display && remembered) || [...menu.querySelectorAll('[data-speed]')].find(el => Number(el.dataset.speed) === 2) || findOption(menu);
    if (!option) {
      option = findOption(root);
      if (!option) {
        const floating = [...menu.ownerDocument.querySelectorAll('[role=listbox], [role=menu], .el-popper, .ant-dropdown')]
          .filter(visible).map(findOption).filter(Boolean);
        if (floating.length === 1) option = floating[0];
      }
    }
    if (!option) return false;
    const rect = option.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const init = { bubbles: true, view: win, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    const hit = menu.ownerDocument.elementFromPoint(init.clientX, init.clientY);
    if (!hit || !option.contains(hit)) return false;
    const receiver = hit;
    lastAutoTarget = describeOption(receiver);
    for (const type of ['mouseover', 'mousemove', 'mousedown', 'mouseup', 'click']) {
      if (type === 'mousedown' || type === 'mouseup') {
        receiver.dispatchEvent(new win.PointerEvent(type === 'mousedown' ? 'pointerdown' : 'pointerup',
          {...init, pointerType: 'mouse', isPrimary: true, buttons: type === 'mousedown' ? 1 : 0}));
      }
      receiver.dispatchEvent(new win.MouseEvent(type, {...init, buttons: type === 'mousedown' ? 1 : 0}));
    }
    return true;
  }

  function setPlaybackDefaults(video) {
    const key = lessonId() + '|' + video.currentSrc;
    const now = performance.now();
    let state = nativeSettings.get(video);
    if (!state || state.key !== key) {
      state = {key, until: now + 10000, next: now, attempts: 0, opened: false, display: null,
        muteClicked: false, settled: 0};
      nativeSettings.set(video, state);
    }
    if (now < state.next) return;
    if (!running && now > state.until) return;
    state.next = now + 650;
    const { root, menu, trigger } = playerControls(video);
    const display = trigger || menu?.querySelector('xt-speedvalue, .xt_video_player_common_value') ||
      (menu && [...menu.querySelectorAll('*')].find(el => !el.children.length && visible(el) &&
        !el.closest(listSelector) && rateLabel.test(el.textContent.trim())));
    if (state.menu !== menu || state.display !== display) {
      holdSpeedMenu(null);
      state.menu = menu;
      state.display = display;
      state.readyAt = now + 900;
      state.attempts = 0;
      state.opened = false;
      state.settled = 0;
    }
    if (!tabAudioAvailable && !state.muteClicked) {
      state.muteClicked = true;
      video.muted = true;
    }
    if (switching || video.ended || video.paused || video.readyState < 2 || now < state.readyAt) return;
    const confirmed = targetRate.test(display?.textContent.trim() || '');
    if (confirmed && video.playbackRate === 2) {
      holdSpeedMenu(null);
      state.settled++;
      state.status = '';
      return;
    }
    if (state.settled >= 3) {
      state.attempts = 0;
      state.opened = false;
    }
    state.settled = 0;
    if (!menu) {
      state.status = '未找到倍速菜单';
      return;
    }
    if (state.attempts >= 2) {
      if (running) holdSpeedMenu(menu);
      state.status = '自动选择未生效，请点原生菜单 2.00X';
      return;
    }
    if (running && state.opened && !confirmed) holdSpeedMenu(menu);
    if (clickSpeed(menu, trigger, root, state)) {
      state.attempts++;
      state.opened = false;
      state.status = '已点选，等待读数';
      state.next = now + 2000;
    } else {
      state.status = '已点开倍速按钮，等待可点的 2× 选项';
    }

  }

  function courseVideo() {
    const videos = homeworkDocuments().flatMap(doc => [...doc.querySelectorAll('video')]);
    return videos.find(v => v.ownerDocument.pictureInPictureElement === v) ||
      videos.find(v => visible(v) && !v.paused) ||
      videos.find(visible) || videos.find(v => !v.paused) || videos[0];
  }

  function currentRow() {
    const items = [...document.querySelectorAll('.leaf-item')];
    const title = document.querySelector('.unit-title')?.textContent.trim();
    const matches = title && items.filter(row =>
      row.querySelector('.leaf-item-title')?.textContent.trim() === title);
    const selected = items.find(row => row.classList.contains('is-active'));
    return matches?.length === 1 ? matches[0] : selected;
  }

  let switchFrom = '';
  let previousSource = '';
  let footerFallback = null;
  let fallbackAt = 0;
  const lessonId = () => location.pathname + '?' + (new URLSearchParams(location.search).get('node_id') || '');

  function play(video) {
    setPlaybackDefaults(video);
    player = video;
    button.textContent = '停止连播';
    video.play().catch(() => {
      if (running && player === video) button.textContent = '请点击播放器播放 · 停止连播';
    });
  }
  button.onclick = () => {
    if (running) return stop('开始视频连播');
    active = currentRow();
    const video = courseVideo();
    if (!video) return stop('请打开一个课程视频后重试');
    running = true;
    connectTabAudio();
    nativeSettings.delete(video);
    play(video);
  };

  function advance(video) {
    if (!running || switching || video !== player || !video.ended) return;
    const items = [...document.querySelectorAll('.leaf-item')];
    // Vue can replace the selected directory element while the same video plays.
    const index = items.indexOf(currentRow() || active);
    let next = index < 0 ? null : items.slice(index + 1).find(item =>
      item.querySelector('.leaf-item-tag')?.textContent.trim() === '视频');
    nextRow = next;
    if (!next) {
      // Some chapters mount their leaves only after navigating to the knowledge point.
      next = document.querySelector('.nav-footer .nav-next, .nav-next');
      if (!next || !next.getClientRects().length ||
          next.matches('[disabled], [aria-disabled="true"], .disabled, .is-disabled')) {
        return stop(index < 0 ? '未定位当前目录项 · 点击重试' : '未找到后续视频入口 · 重新开始');
      }
    }
    const footer = document.querySelector('.nav-next');
    footerFallback = nextRow && footer && visible(footer) &&
      !footer.matches('[disabled], [aria-disabled=true], .disabled, .is-disabled') ? footer : null;
    switchFrom = lessonId();
    previousSource = video.currentSrc;
    fallbackAt = Date.now() + 3500;
    switching = true;
    deadline = Date.now() + 30000;
    button.textContent = '正在切换视频 · 停止连播';
    next.click();
  }
  document.addEventListener('ended', event => advance(event.target), true);

  setInterval(() => {
    if (running && tabAudioAvailable && Date.now() >= nextAudioCheck) {
      nextAudioCheck = Date.now() + 20000;
      connectTabAudio();
      audioPort?.postMessage({check: true});
    }
    const onVideo = videoRoute();
    button.hidden = !onVideo;
    diagnosticButton.hidden = !onVideo;
    if (!onVideo) diagnostics.hidden = true;
    homework.hidden = !isHomework();
    auto.hidden = homework.hidden && !continuous;
    tickHomework();
    syncPlayer(onVideo);
  }, 650);

  function syncPlayer(onVideo) {
    if (!onVideo && running) {
      if (switching && Date.now() < deadline) return;
      return stop('请打开视频后继续连播');
    }
    if (!onVideo) return;
    const video = courseVideo();
    if (video) setPlaybackDefaults(video);
    if (!running) return;
    if (video && !switching && !video.paused) {
      const sound = tabAudioAvailable ? (tabSilent ? '标签页静音' : '标签页静音未确认') : (video.muted || video.volume === 0 ? '媒体静音' : '有声');
      const display = nativeSettings.get(video)?.display;
      const nativeRate = display?.isConnected ? display.textContent.trim() : '';
      button.textContent = '停止连播 · 媒体 ' + video.playbackRate + '× · ' + sound +
        (nativeRate ? ' · 控制栏 ' + nativeRate : ' · 控制栏未读取') +
        (nativeSettings.get(video)?.status ? ' · ' + nativeSettings.get(video).status : '');
      button.title = '雨课堂助手 1.19.0，显示当前媒体元素的实测状态';
    }
    const row = currentRow();
    if (switching) {
      const changed = lessonId() !== switchFrom || (nextRow && row === nextRow && row !== active);
      if (changed && video && !video.ended &&
          (video !== player || video.currentSrc !== previousSource || video.readyState >= 2)) {
        switching = false;
        active = row;
        nativeSettings.delete(video);
        play(video);
      } else if (!changed && footerFallback?.isConnected && Date.now() >= fallbackAt) {
        const fallback = footerFallback;
        footerFallback = null;
        if (visible(fallback)) fallback.click();
      } else if (Date.now() > deadline) stop('切换未完成 · 请打开下一视频');
      return;
    }
    if (video?.ended && video === player) return advance(video);
    if (video && !video.ended && (row !== active || video !== player)) {
      active = row;
      play(video);
    }
  }

  const videoRoute = () => /^\/ai-workspace\/lms-graph\/\d+\/video\/\d+\/?$/.test(location.pathname);
  document.addEventListener('loadedmetadata', ({target}) => {
    if (target instanceof HTMLVideoElement && videoRoute()) nativeSettings.delete(target);
  }, true);

  // A newly loaded player can be ready before a background tab's next timer tick.
  document.addEventListener('loadeddata', event => {
    if (running && event.target instanceof HTMLVideoElement) {
      syncPlayer(videoRoute());
    }
  }, true);
})();
