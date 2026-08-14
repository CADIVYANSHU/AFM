/* CA Final Advanced Financial Management (AFM) – KBC Style Pro Application Logic */

(function () {
  // ============================================================
  //  STATE MANAGEMENT
  // ============================================================
  let questionsData = [];    // Full questions array from window.AFM_MCQS_QUESTIONS
  let activeQuestions = [];  // Filtered questions array (all or specific case scenario)
  let currentIdx = 0;        // Current index in activeQuestions

  let isAnswered = false;
  let selectedOption = null;
  let sessionAnswers = [];   // idx -> { qIdx, qId, question, selectedOption, correctOption, isCorrect, options, type, skipped }
  let markedForReview = new Set();
  let hiddenOptionsPerQuestion = {}; // qId -> array of hidden option indices for 50:50

  // ============================================================
  //  LIFELINE STATE TRACKING (as per updated rules)
  // ============================================================
  // 50:50 -> 1 per question separately
  let used5050PerQuestion = {};     // qId -> boolean

  // Expert Advice -> 1 per Case Scenario (or per 10 MCQs if no case scenarios)
  let usedExpertScenarios = {};     // csNum -> boolean

  // Audience Poll -> 1 per Case Scenario (or per 10 MCQs if no case scenarios)
  let usedPollScenarios = {};       // csNum -> boolean

  let isPassageExpanded = true;
  let startTime = Date.now();
  let timerInterval = null;
  let totalSecondsSpent = 0;
  let currentAnalysisFilter = 'all';

  // ============================================================
  //  AUDIO FEEDBACK (Web Audio API – no external files needed)
  // ============================================================
  let audioCtx = null;
  function getAudioContext() {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
    return audioCtx;
  }

  function playTone(freq, type, duration, gainVal = 0.1) {
    try {
      const ctx = getAudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      gain.gain.setValueAtTime(gainVal, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch (e) {}
  }

  function playBeep(freq = 440, type = 'sine', duration = 0.08) {
    playTone(freq, type, duration, 0.08);
  }

  function soundCorrect() {
    try {
      const ctx = getAudioContext();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523.25, now);   // C5
      osc.frequency.setValueAtTime(659.25, now + 0.1); // E5
      osc.frequency.setValueAtTime(783.99, now + 0.2); // G5
      gain.gain.setValueAtTime(0.15, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(now + 0.4);
    } catch (e) {}
  }

  function soundWrong() {
    try {
      const ctx = getAudioContext();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now);    // A3
      osc.frequency.setValueAtTime(175, now + 0.12); // F3
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(now + 0.35);
    } catch (e) {}
  }

  function soundAnalysis() {
    try {
      const ctx = getAudioContext();
      const now = ctx.currentTime;
      [440, 554.37, 659.25, 880].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.1);
        gain.gain.setValueAtTime(0.1, now + idx * 0.1);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.1 + 0.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.1);
        osc.stop(now + idx * 0.1 + 0.3);
      });
    } catch (e) {}
  }

  // ============================================================
  //  TOAST NOTIFICATIONS
  // ============================================================
  function showToast(msg, duration = 2500) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.innerText = msg;
    toast.classList.add('show');
    setTimeout(() => {
      toast.classList.remove('show');
    }, duration);
  }

  // ============================================================
  //  DATA FETCHING & SCENARIO DROPDOWN
  // ============================================================
  function fetchQuestions() {
    if (window.AFM_MCQS_QUESTIONS && window.AFM_MCQS_QUESTIONS.length > 0) {
      questionsData = window.AFM_MCQS_QUESTIONS;
    } else if (window.FR_MCQS_QUESTIONS && window.FR_MCQS_QUESTIONS.length > 0) {
      questionsData = window.FR_MCQS_QUESTIONS;
    } else {
      questionsData = [];
    }

    populateScenarioDropdown();
    startQuizWithScenario('all');
  }

  function populateScenarioDropdown() {
    const select = document.getElementById('cs-select');
    if (!select) return;

    // Clear existing options beyond "All Scenarios"
    while (select.options.length > 1) select.remove(1);

    // Get unique case scenario numbers in order
    const caseNums = [...new Set(questionsData.map(q => q.caseScenarioNum))].sort((a, b) => a - b);

    caseNums.forEach(csNum => {
      const q = questionsData.find(q => q.caseScenarioNum === csNum);
      const opt = document.createElement('option');
      opt.value = csNum;
      opt.textContent = q ? (q.caseScenarioTitle || `Case Scenario ${csNum}`) : `Case Scenario ${csNum}`;
      select.appendChild(opt);
    });
  }

  function onScenarioChange() {
    playBeep(400, 'sine', 0.05);
    const select = document.getElementById('cs-select');
    const val = select ? select.value : 'all';
    startQuizWithScenario(val);
  }

  function startQuizWithScenario(csVal) {
    currentIdx = 0;
    isAnswered = false;
    selectedOption = null;
    markedForReview = new Set();
    hiddenOptionsPerQuestion = {};

    // Reset all lifelines completely for each new quiz session
    used5050PerQuestion = {};
    usedExpertScenarios = {};
    usedPollScenarios = {};

    const csNum = parseInt(csVal);
    if (csVal === 'all' || isNaN(csNum)) {
      activeQuestions = [...questionsData];
    } else {
      activeQuestions = questionsData.filter(q => q.caseScenarioNum === csNum);
    }

    if (activeQuestions.length === 0) {
      activeQuestions = [...questionsData];
    }

    sessionAnswers = new Array(activeQuestions.length).fill(null);

    // Start / restart timer
    if (timerInterval) clearInterval(timerInterval);
    startTime = Date.now();
    totalSecondsSpent = 0;
    startTimer();

    loadQuestion();
  }

  // ============================================================
  //  TIMER
  // ============================================================
  function startTimer() {
    const display = document.getElementById('timer-display');
    timerInterval = setInterval(() => {
      totalSecondsSpent = Math.floor((Date.now() - startTime) / 1000);
      const m = String(Math.floor(totalSecondsSpent / 60)).padStart(2, '0');
      const s = String(totalSecondsSpent % 60).padStart(2, '0');
      if (display) display.innerText = `${m}:${s}`;
    }, 1000);
  }

  // ============================================================
  //  QUESTION LOADING
  // ============================================================
  function loadQuestion() {
    const q = activeQuestions[currentIdx];
    if (!q) return;

    isAnswered = !!sessionAnswers[currentIdx];
    selectedOption = null;

    // Close any open modals
    const expModal = document.getElementById('explanation-modal');
    if (expModal) expModal.classList.add('hidden');

    // Update Category & Scenario Title tag
    const categoryTag = q.type
      ? `<span class="inline-block bg-blue-500/20 text-blue-300 border border-blue-500/40 text-[11px] px-2.5 py-0.5 rounded-md mb-2 font-semibold">${q.type}</span><br>`
      : '';

    // Handle Case Scenario Passage Card
    const passageCard = document.getElementById('scenario-passage-card');
    if (q.passage && q.passage.trim() !== '') {
      passageCard.classList.remove('hidden');
      document.getElementById('scenario-title').innerText = q.caseScenarioTitle || `Case Scenario ${q.caseScenarioNum}`;
      document.getElementById('scenario-passage-content').innerText = q.passage;

      const select = document.getElementById('cs-select');
      if (select && q.caseScenarioNum) {
        select.value = q.caseScenarioNum.toString();
      }
    } else {
      passageCard.classList.add('hidden');
    }

    // Question Text & Score Counter
    document.getElementById('question-text').innerHTML = `${categoryTag}<span class="text-yellow-400 font-bold tracking-wider">Q${currentIdx + 1}.</span> ${q.question.replace(/^Q\d+[\.\)]\s*/, '')}`;
    document.getElementById('score-counter').innerText = `Q: ${currentIdx + 1} / ${activeQuestions.length}`;

    // Update Bookmark Ribbon
    const markBtn = document.getElementById('mark-review-btn');
    if (markBtn) {
      if (markedForReview.has(currentIdx)) {
        markBtn.classList.add('bg-yellow-500', 'text-black', 'border-yellow-300');
        markBtn.classList.remove('bg-white/10', 'text-gray-300');
        markBtn.innerHTML = '<i class="fa-solid fa-bookmark text-amber-900"></i> Marked';
      } else {
        markBtn.classList.remove('bg-yellow-500', 'text-black', 'border-yellow-300');
        markBtn.classList.add('bg-white/10', 'text-gray-300');
        markBtn.innerHTML = '<i class="fa-regular fa-bookmark"></i> Mark';
      }
    }

    // Lifeline buttons state update
    updateLifelineUI(q);

    // Build Options Grid
    const grid = document.getElementById('options-grid');
    grid.innerHTML = '';

    const hiddenOpts = hiddenOptionsPerQuestion[q.id] || [];
    const prevAnswer = sessionAnswers[currentIdx];

    q.options.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.id = `opt-${idx}`;
      btn.onclick = () => selectOption(idx);
      btn.className = 'option-btn text-left p-4 md:p-5 text-[14px] md:text-[15px] font-medium rounded-xl flex items-start gap-3 w-full transition-all duration-200';

      const optLabel = String.fromCharCode(65 + idx); // A, B, C, D
      const isHidden = hiddenOpts.includes(idx);

      if (isHidden) {
        btn.style.opacity = '0.2';
        btn.style.pointerEvents = 'none';
        btn.innerHTML = `<span class="w-6 h-6 rounded-full bg-gray-800 text-gray-500 flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">${optLabel}</span> <span class="leading-relaxed text-gray-500 line-through">Option eliminated by 50:50</span>`;
      } else {
        btn.innerHTML = `<span class="w-6 h-6 rounded-full bg-yellow-500/20 text-yellow-400 border border-yellow-500/40 flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">${optLabel}</span> <span class="leading-relaxed">${opt.replace(/^\([a-d]\)\s*/i, '')}</span>`;
      }

      // If question was already answered in this session
      if (prevAnswer) {
        isAnswered = true;
        btn.disabled = true;
        if (idx === q.correctOption) {
          btn.classList.add('option-correct');
        } else if (idx === prevAnswer.selectedOption) {
          btn.classList.add('option-wrong');
        }
      }

      grid.appendChild(btn);
    });

    // Toggle Passage Default State
    const content = document.getElementById('scenario-passage-content');
    const chevron = document.getElementById('passage-chevron');
    const toggleText = document.getElementById('passage-toggle-text');
    if (isPassageExpanded) {
      content.classList.remove('hidden');
      if (chevron) chevron.className = 'fa-solid fa-chevron-up mr-1';
      if (toggleText) toggleText.innerText = 'Hide Context';
    } else {
      content.classList.add('hidden');
      if (chevron) chevron.className = 'fa-solid fa-chevron-down mr-1';
      if (toggleText) toggleText.innerText = 'Show Context';
    }
  }

  // ============================================================
  //  LIFELINE UI STATUS & UPDATES
  // ============================================================
  function updateLifelineUI(q) {
    const btn5050 = document.getElementById('life-5050');
    const btnExpert = document.getElementById('life-expert');
    const btnPoll = document.getElementById('life-poll');

    const csNum = q.caseScenarioNum || 0;
    const qId = q.id;

    // 1. 50:50 Lifeline → Available per question separately
    const used5050 = !!used5050PerQuestion[qId];
    if (btn5050) {
      if (used5050) {
        btn5050.disabled = true;
        btn5050.classList.remove('lifeline-available');
        btn5050.classList.add('opacity-40', 'cursor-not-allowed');
        btn5050.title = '50:50 already used for this question';
      } else {
        btn5050.disabled = false;
        btn5050.classList.add('lifeline-available');
        btn5050.classList.remove('opacity-40', 'cursor-not-allowed');
        btn5050.title = 'Use 50:50 Lifeline (Eliminate 2 wrong options)';
      }
    }

    // 2. Expert Advice → 1 per Case Scenario
    const usedExpert = !!usedExpertScenarios[csNum];
    if (btnExpert) {
      if (usedExpert) {
        btnExpert.disabled = true;
        btnExpert.classList.remove('lifeline-available');
        btnExpert.classList.add('opacity-40', 'cursor-not-allowed');
        btnExpert.title = `Expert Advice used for Case Scenario ${csNum}`;
      } else {
        btnExpert.disabled = false;
        btnExpert.classList.add('lifeline-available');
        btnExpert.classList.remove('opacity-40', 'cursor-not-allowed');
        btnExpert.title = `Expert Advice available for Case Scenario ${csNum}`;
      }
    }

    // 3. Audience Poll → 1 per Case Scenario
    const usedPoll = !!usedPollScenarios[csNum];
    if (btnPoll) {
      if (usedPoll) {
        btnPoll.disabled = true;
        btnPoll.classList.remove('lifeline-available');
        btnPoll.classList.add('opacity-40', 'cursor-not-allowed');
        btnPoll.title = `Audience Poll used for Case Scenario ${csNum}`;
      } else {
        btnPoll.disabled = false;
        btnPoll.classList.add('lifeline-available');
        btnPoll.classList.remove('opacity-40', 'cursor-not-allowed');
        btnPoll.title = `Audience Poll available for Case Scenario ${csNum}`;
      }
    }
  }

  // ============================================================
  //  LIFELINE ACTIONS
  // ============================================================
  function use5050() {
    const q = activeQuestions[currentIdx];
    if (!q || isAnswered) return;
    const qId = q.id;

    if (used5050PerQuestion[qId]) {
      showToast('⚡ 50:50 lifeline already used for this question!');
      return;
    }

    playBeep(700, 'sine', 0.1);
    used5050PerQuestion[qId] = true;

    const correctOpt = q.correctOption;
    const wrongOpts = [0, 1, 2, 3].filter(i => i !== correctOpt);

    // Randomly pick 2 wrong options to eliminate
    const shuffled = wrongOpts.sort(() => Math.random() - 0.5);
    const toHide = shuffled.slice(0, 2);

    hiddenOptionsPerQuestion[qId] = toHide;

    // Apply visual immediately
    toHide.forEach(i => {
      const btn = document.getElementById(`opt-${i}`);
      if (btn) {
        btn.style.opacity = '0.2';
        btn.style.pointerEvents = 'none';
        btn.innerHTML = `<span class="w-6 h-6 rounded-full bg-gray-800 text-gray-500 flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">${String.fromCharCode(65 + i)}</span> <span class="leading-relaxed text-gray-500 line-through">Option eliminated by 50:50</span>`;
      }
    });

    updateLifelineUI(q);
    showToast('⚡ 50:50 used! Two wrong options eliminated.');
  }

  function useExpertAdvice() {
    const q = activeQuestions[currentIdx];
    if (!q) return;
    const csNum = q.caseScenarioNum || 0;

    if (usedExpertScenarios[csNum]) {
      showToast(`🔒 Expert Advice already used for Case Scenario ${csNum}!`);
      return;
    }

    playBeep(600, 'sine', 0.1);
    usedExpertScenarios[csNum] = true;

    const optLabels = ['A', 'B', 'C', 'D'];
    const correctLabel = optLabels[q.correctOption];
    const correctText = q.options[q.correctOption].replace(/^\([a-d]\)\s*/i, '');

    // Build expert hints (avoid giving direct answer, give analytical hint)
    const hints = [
      `🎯 Focus on the <strong>core concept</strong> being tested in this question.`,
      `📊 This is an <strong>AFM computation</strong> — carefully re-check your formula and assumptions.`,
      `💡 The expert narrows it down to <strong>Option (${correctLabel})</strong> based on detailed analysis.`,
    ];

    const content = document.getElementById('expert-content');
    if (content) {
      content.innerHTML = `
        <div class="space-y-3">
          ${hints.map(h => `<div class="text-xs text-gray-200 bg-white/5 p-3 rounded-xl border border-white/10 leading-relaxed">${h}</div>`).join('')}
          <div class="text-xs text-yellow-300 font-semibold bg-yellow-500/10 p-3 rounded-xl border border-yellow-500/30">
            📌 Expert strongly recommends: <span class="font-black text-yellow-400">Option (${correctLabel})</span> — ${correctText}
          </div>
        </div>`;
    }

    document.getElementById('expert-overlay').classList.add('show');
    updateLifelineUI(q);
    showToast('🧠 Expert Advice used for this Case Scenario!');
  }

  function closeExpert() {
    playBeep(400, 'sine', 0.05);
    document.getElementById('expert-overlay').classList.remove('show');
  }

  function useAudiencePoll() {
    const q = activeQuestions[currentIdx];
    if (!q) return;
    const csNum = q.caseScenarioNum || 0;

    if (usedPollScenarios[csNum]) {
      showToast(`🔒 Audience Poll already used for Case Scenario ${csNum}!`);
      return;
    }

    playBeep(550, 'sine', 0.1);
    usedPollScenarios[csNum] = true;

    // Simulate realistic audience poll percentages favouring correct answer
    const correctOpt = q.correctOption;
    const numOpts = q.options.length;
    const hiddenOpts = hiddenOptionsPerQuestion[q.id] || [];
    const visibleOpts = [0, 1, 2, 3].filter(i => !hiddenOpts.includes(i));

    let pcts = [0, 0, 0, 0];
    // Correct option gets majority (55–75%), rest split remaining
    let correctPct = 55 + Math.floor(Math.random() * 21); // 55-75
    let remaining = 100 - correctPct;
    const otherVisible = visibleOpts.filter(i => i !== correctOpt);
    otherVisible.forEach((i, idx) => {
      pcts[i] = idx === otherVisible.length - 1 ? remaining : Math.floor(remaining / otherVisible.length);
      remaining -= pcts[i];
    });
    pcts[correctOpt] = correctPct;

    // Render poll bars
    const barsDiv = document.getElementById('poll-bars');
    barsDiv.innerHTML = '';
    visibleOpts.forEach(idx => {
      const pct = pcts[idx];
      const label = String.fromCharCode(65 + idx);
      const optText = q.options[idx].replace(/^\([a-d]\)\s*/i, '');
      const isCorrect = idx === correctOpt;
      const barColor = isCorrect ? 'poll-bar-correct' : 'poll-bar-wrong';

      barsDiv.innerHTML += `
        <div>
          <div class="flex justify-between items-center mb-1">
            <span class="${isCorrect ? 'text-green-400' : 'text-gray-300'} text-xs font-semibold">Option ${label} ${isCorrect ? '✓' : ''}</span>
            <span class="${isCorrect ? 'text-green-400' : 'text-gray-400'} text-xs font-bold">${pct}%</span>
          </div>
          <div class="poll-bar-bg">
            <div class="poll-bar-fill ${barColor}" style="width: 0%;" id="poll-fill-${idx}">
              ${pct > 12 ? `${pct}%` : ''}
            </div>
          </div>
          <div class="text-[10px] text-gray-400 mt-0.5 truncate">${optText.substring(0, 60)}${optText.length > 60 ? '...' : ''}</div>
        </div>
      `;
    });

    document.getElementById('poll-overlay').classList.add('show');

    // Animate bars
    setTimeout(() => {
      visibleOpts.forEach(idx => {
        const fill = document.getElementById(`poll-fill-${idx}`);
        if (fill) fill.style.width = `${pcts[idx]}%`;
      });
    }, 100);

    updateLifelineUI(q);
    showToast('📊 Audience Poll used for this Case Scenario!');
  }

  function closePoll() {
    playBeep(400, 'sine', 0.05);
    document.getElementById('poll-overlay').classList.remove('show');
  }

  // ============================================================
  //  OPTION SELECTION & LOCKING
  // ============================================================
  function selectOption(idx) {
    if (isAnswered) return;
    playBeep(350, 'sine', 0.08);

    const grid = document.getElementById('options-grid');
    const buttons = grid.children;
    for (let btn of buttons) btn.classList.remove('option-selected');

    selectedOption = idx;
    const selectedBtn = document.getElementById(`opt-${idx}`);
    if (selectedBtn) selectedBtn.classList.add('option-selected');

    setTimeout(() => lockAnswer(idx), 500);
  }

  function lockAnswer(idx) {
    if (isAnswered) return;
    isAnswered = true;

    const q = activeQuestions[currentIdx];
    const selectedBtn = document.getElementById(`opt-${idx}`);
    const correctBtn = document.getElementById(`opt-${q.correctOption}`);

    if (selectedBtn) selectedBtn.classList.remove('option-selected');

    const isCorrect = (idx === q.correctOption);

    // Record answer
    sessionAnswers[currentIdx] = {
      qIdx: currentIdx,
      qId: q.id || (currentIdx + 1),
      question: q.question,
      selectedOption: idx,
      correctOption: q.correctOption,
      isCorrect: isCorrect,
      options: q.options,
      type: q.type || '',
      explanation: q.explanation || ''
    };

    if (isCorrect) {
      if (selectedBtn) selectedBtn.classList.add('option-correct');
      soundCorrect();
      setTimeout(() => showExplanationModal(true), 900);
    } else {
      if (selectedBtn) selectedBtn.classList.add('option-wrong');
      if (correctBtn) correctBtn.classList.add('option-correct');
      soundWrong();
      setTimeout(() => showExplanationModal(false), 900);
    }
  }

  // ============================================================
  //  EXPLANATION MODAL
  // ============================================================
  function showExplanationModal(isCorrect) {
    const q = activeQuestions[currentIdx];
    const modal = document.getElementById('explanation-modal');
    const title = document.getElementById('modal-title');
    const subtitle = document.getElementById('modal-subtitle');
    const continueBtn = document.getElementById('modal-continue-btn');

    const optLabels = ['A', 'B', 'C', 'D'];
    const correctLabel = optLabels[q.correctOption];
    const correctText = q.options[q.correctOption].replace(/^\([a-d]\)\s*/i, '');

    if (isCorrect) {
      title.innerHTML = `<i class="fa-solid fa-circle-check text-green-400 text-3xl"></i> <span class="text-green-400">Brilliant! Correct Answer</span>`;
      subtitle.innerHTML = `<div class="text-green-300 font-semibold text-sm mb-2">Option (${correctLabel}): ${correctText}</div>`;
      if (q.explanation) {
        subtitle.innerHTML += `<div class="text-gray-300 text-xs md:text-sm text-left bg-black/50 p-4 rounded-xl border border-green-500/30 max-h-52 overflow-y-auto leading-relaxed"><b>AFM Reasoning:</b><br>${q.explanation}</div>`;
      }
    } else {
      title.innerHTML = `<i class="fa-solid fa-circle-xmark text-red-500 text-3xl"></i> <span class="text-red-400">Incorrect!</span>`;
      subtitle.innerHTML = `<div class="text-yellow-300 font-bold text-sm mb-2">Correct Answer is Option (${correctLabel}): ${correctText}</div>`;
      if (q.explanation) {
        subtitle.innerHTML += `<div class="text-gray-300 text-xs md:text-sm text-left bg-black/50 p-4 rounded-xl border border-red-500/30 max-h-52 overflow-y-auto leading-relaxed"><b>AFM Reasoning:</b><br>${q.explanation}</div>`;
      }
    }

    if (currentIdx === activeQuestions.length - 1) {
      continueBtn.innerHTML = '<i class="fa-solid fa-trophy mr-2 text-yellow-400"></i> Finish & View Analysis';
    } else {
      continueBtn.innerHTML = 'Next Question <i class="fa-solid fa-arrow-right ml-2"></i>';
    }

    modal.classList.remove('hidden');
  }

  function continueFromExplanation() {
    playBeep(450, 'sine', 0.05);
    document.getElementById('explanation-modal').classList.add('hidden');

    if (currentIdx < activeQuestions.length - 1) {
      currentIdx++;
      loadQuestion();
    } else {
      showAnalysis();
    }
  }

  // ============================================================
  //  NAVIGATION & PALETTE
  // ============================================================
  function nextQuestion() {
    playBeep(450, 'sine', 0.05);

    // If not answered, record as skipped
    if (!sessionAnswers[currentIdx]) {
      const q = activeQuestions[currentIdx];
      sessionAnswers[currentIdx] = {
        qIdx: currentIdx,
        qId: q.id || (currentIdx + 1),
        question: q.question,
        selectedOption: null,
        correctOption: q.correctOption,
        isCorrect: false,
        options: q.options,
        type: q.type || '',
        explanation: q.explanation || '',
        skipped: true
      };
    }

    if (currentIdx < activeQuestions.length - 1) {
      currentIdx++;
      loadQuestion();
    } else {
      showAnalysis();
    }
  }

  function prevQuestion() {
    playBeep(350, 'sine', 0.05);
    if (currentIdx > 0) {
      currentIdx--;
      loadQuestion();
    }
  }

  function toggleMarkForReview() {
    playBeep(600, 'sine', 0.05);
    if (markedForReview.has(currentIdx)) {
      markedForReview.delete(currentIdx);
      showToast('Removed from Marked for Review');
    } else {
      markedForReview.add(currentIdx);
      showToast('🔖 Marked for Review!');
    }
    loadQuestion();
  }

  function togglePassage() {
    playBeep(400, 'sine', 0.05);
    const content = document.getElementById('scenario-passage-content');
    const chevron = document.getElementById('passage-chevron');
    const toggleText = document.getElementById('passage-toggle-text');

    isPassageExpanded = !isPassageExpanded;
    if (isPassageExpanded) {
      content.classList.remove('hidden');
      if (chevron) chevron.className = 'fa-solid fa-chevron-up mr-1';
      if (toggleText) toggleText.innerText = 'Hide Context';
    } else {
      content.classList.add('hidden');
      if (chevron) chevron.className = 'fa-solid fa-chevron-down mr-1';
      if (toggleText) toggleText.innerText = 'Show Context';
    }
  }

  function openPalette() {
    playBeep(500, 'sine', 0.05);
    const grid = document.getElementById('palette-grid');
    if (!grid) return;
    grid.innerHTML = '';

    activeQuestions.forEach((q, idx) => {
      const btn = document.createElement('button');
      btn.className = 'palette-btn';
      btn.textContent = idx + 1;

      const ans = sessionAnswers[idx];
      if (idx === currentIdx) {
        btn.classList.add('current');
      }
      if (markedForReview.has(idx)) {
        btn.classList.add('marked');
      }
      if (ans) {
        if (ans.skipped) {
          // skipped - default slate color
        } else if (ans.isCorrect) {
          btn.classList.add('answered');
        } else {
          btn.classList.add('wrong');
        }
      }

      btn.onclick = () => {
        playBeep(400, 'sine', 0.05);
        currentIdx = idx;
        closePalette();
        loadQuestion();
      };

      grid.appendChild(btn);
    });

    document.getElementById('palette-modal').classList.remove('hidden');
  }

  function closePalette() {
    playBeep(400, 'sine', 0.05);
    document.getElementById('palette-modal').classList.add('hidden');
  }

  // ============================================================
  //  ANALYSIS / RESULTS
  // ============================================================
  function showAnalysis() {
    if (timerInterval) clearInterval(timerInterval);
    soundAnalysis();

    const total = sessionAnswers.filter(a => a).length;
    const correctCount = sessionAnswers.filter(a => a && a.isCorrect).length;
    const wrongCount = sessionAnswers.filter(a => a && !a.isCorrect && !a.skipped).length;
    const skippedCount = sessionAnswers.filter(a => a && a.skipped).length;
    const percentage = total > 0 ? Math.round((correctCount / activeQuestions.length) * 100) : 0;

    // Score Ring Animation
    const circumference = 2 * Math.PI * 52; // ~326.7
    const ring = document.getElementById('analysis-ring');
    const offset = circumference - (circumference * percentage / 100);
    if (ring) {
      ring.style.strokeDasharray = circumference;
      ring.style.strokeDashoffset = circumference;
      setTimeout(() => {
        ring.style.strokeDashoffset = offset;
        if (percentage >= 70) ring.style.stroke = '#4ade80';
        else if (percentage >= 40) ring.style.stroke = '#f59e0b';
        else ring.style.stroke = '#ef4444';
      }, 200);
    }

    const percentText = document.getElementById('analysis-percent');
    if (percentText) percentText.innerText = `${percentage}%`;

    // Stats Row
    const statsRow = document.getElementById('analysis-stats-row');
    if (statsRow) {
      statsRow.innerHTML = `
        <div class="analysis-stat-box">
          <div class="text-2xl font-bold text-white">${activeQuestions.length}</div>
          <div class="text-[10px] text-gray-400 font-semibold mt-1">TOTAL</div>
        </div>
        <div class="analysis-stat-box" style="border-color: rgba(34,197,94,0.4);">
          <div class="text-2xl font-bold text-green-400">${correctCount}</div>
          <div class="text-[10px] text-gray-400 font-semibold mt-1">CORRECT</div>
        </div>
        <div class="analysis-stat-box" style="border-color: rgba(239,68,68,0.4);">
          <div class="text-2xl font-bold text-red-400">${wrongCount}</div>
          <div class="text-[10px] text-gray-400 font-semibold mt-1">WRONG</div>
        </div>
        <div class="analysis-stat-box" style="border-color: rgba(245,158,11,0.4);">
          <div class="text-2xl font-bold text-yellow-400">${skippedCount}</div>
          <div class="text-[10px] text-gray-400 font-semibold mt-1">SKIPPED</div>
        </div>
      `;
    }

    currentAnalysisFilter = 'all';
    renderAnalysisDetails('all');

    // Show trophy credit line at completion
    const trophyLine = document.getElementById('trophy-credit-line');
    if (trophyLine) trophyLine.classList.remove('hidden');

    const overlay = document.getElementById('analysis-overlay');
    if (overlay) overlay.classList.add('show');
  }

  function filterAnalysis(filter) {
    playBeep(400, 'sine', 0.05);
    currentAnalysisFilter = filter;
    renderAnalysisDetails(filter);
  }

  function renderAnalysisDetails(filter) {
    const list = document.getElementById('analysis-detail-list');
    if (!list) return;
    list.innerHTML = '';

    ['all', 'wrong', 'correct', 'skipped'].forEach(f => {
      const btn = document.getElementById(`filter-${f}`);
      if (btn) {
        if (f === filter) {
          btn.classList.add('ring-2', 'ring-white/40', 'bg-yellow-500/20');
        } else {
          btn.classList.remove('ring-2', 'ring-white/40', 'bg-yellow-500/20');
        }
      }
    });

    let items = sessionAnswers.filter(a => a);
    if (filter === 'wrong') items = items.filter(a => !a.isCorrect && !a.skipped);
    else if (filter === 'correct') items = items.filter(a => a.isCorrect);
    else if (filter === 'skipped') items = items.filter(a => a.skipped);

    if (items.length === 0) {
      list.innerHTML = `<div class="text-center text-gray-400 py-8 text-sm">No questions in this category.</div>`;
      return;
    }

    items.forEach(a => {
      let itemClass, statusIcon, statusText;
      if (a.skipped) {
        itemClass = 'analysis-skipped-item';
        statusIcon = '<i class="fa-solid fa-forward text-yellow-400"></i>';
        statusText = '<span class="text-yellow-400 text-[11px] font-bold">SKIPPED</span>';
      } else if (a.isCorrect) {
        itemClass = 'analysis-correct-item';
        statusIcon = '<i class="fa-solid fa-circle-check text-green-400"></i>';
        statusText = '<span class="text-green-400 text-[11px] font-bold">CORRECT</span>';
      } else {
        itemClass = 'analysis-wrong-item';
        statusIcon = '<i class="fa-solid fa-circle-xmark text-red-400"></i>';
        statusText = '<span class="text-red-400 text-[11px] font-bold">WRONG</span>';
      }

      const optLabels = ['A', 'B', 'C', 'D'];
      const yourAnswer = (a.selectedOption !== null && a.selectedOption !== undefined)
        ? `Option (${optLabels[a.selectedOption]}): ${a.options[a.selectedOption].replace(/^\([a-d]\)\s*/i, '')}`
        : 'Not answered';
      const correctAnswer = `Option (${optLabels[a.correctOption]}): ${a.options[a.correctOption].replace(/^\([a-d]\)\s*/i, '')}`;

      let detailHTML = '';
      if (!a.isCorrect) {
        detailHTML = `
          <div class="mt-2 space-y-1 bg-black/30 p-2.5 rounded-lg border border-white/5">
            ${a.selectedOption !== null ? `<div class="text-[11px] text-red-300"><span class="font-semibold text-red-400">Your Answer:</span> ${yourAnswer}</div>` : ''}
            <div class="text-[11px] text-green-300"><span class="font-semibold text-green-400">Correct Answer:</span> ${correctAnswer}</div>
          </div>
        `;
      }

      list.innerHTML += `
        <div class="${itemClass}">
          <div class="flex items-start gap-2.5">
            <div class="mt-0.5 shrink-0 text-base">${statusIcon}</div>
            <div class="flex-1 min-w-0">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-bold text-white">Q${a.qIdx + 1}</span>
                ${statusText}
              </div>
              <p class="text-[11px] text-gray-200 mt-1 leading-relaxed">${a.question}</p>
              ${a.type ? `<span class="inline-block bg-blue-500/10 text-blue-400 text-[9px] px-2 py-0.5 rounded mt-1 font-semibold border border-blue-500/20">${a.type}</span>` : ''}
              ${detailHTML}
              ${a.explanation ? `<div class="mt-2 text-[10px] text-gray-300 bg-black/40 p-2 rounded border border-white/10 leading-relaxed"><b>AFM Reasoning:</b> ${a.explanation}</div>` : ''}
            </div>
          </div>
        </div>
      `;
    });
  }

  function closeAnalysis() {
    playBeep(400, 'sine', 0.05);
    document.getElementById('analysis-overlay').classList.remove('show');
  }

  function retakeQuiz() {
    playBeep(500, 'sine', 0.05);
    closeAnalysis();
    const select = document.getElementById('cs-select');
    const val = select ? select.value : 'all';
    startQuizWithScenario(val);
  }

  // ============================================================
  //  GLOBAL EXPORTS FOR HTML onclick HANDLERS
  // ============================================================
  window.retakeQuiz = retakeQuiz;
  window.use5050 = use5050;
  window.useExpertAdvice = useExpertAdvice;
  window.closeExpert = closeExpert;
  window.useAudiencePoll = useAudiencePoll;
  window.closePoll = closePoll;
  window.selectOption = selectOption;
  window.continueFromExplanation = continueFromExplanation;
  window.nextQuestion = nextQuestion;
  window.prevQuestion = prevQuestion;
  window.toggleMarkForReview = toggleMarkForReview;
  window.togglePassage = togglePassage;
  window.openPalette = openPalette;
  window.closePalette = closePalette;
  window.onScenarioChange = onScenarioChange;
  window.filterAnalysis = filterAnalysis;
  window.closeAnalysis = closeAnalysis;
  window.showAnalysis = showAnalysis;

  // Initialize on DOM Ready
  document.addEventListener('DOMContentLoaded', fetchQuestions);

})();
