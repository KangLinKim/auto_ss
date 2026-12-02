"use strict";

const $ = (id) => document.getElementById(id);
const state = { files: [], pages: [], index: 0, selected: 0, moving: "", underlineStart: null, busy: false, revision: 0 };
const marks = {};
const prompt = `이 페이지의 각 수학 문제와 학생의 풀이를 분석하세요. 반드시 JSON 스키마로 응답하세요.
풀이는 이미지에 실제로 쓰인 내용만 옮기세요. 설명, 추론이나 없는 글자는 추가하지 마세요.
판독할 수 없는 부분은 [판독 불가]로 표시하세요. 풀이는 Markdown이나 LaTeX 없이 일반 텍스트로 쓰고 실제 줄바꿈을 보존하세요.
답뿐 아니라 풀이도 검토하세요. verdict는 correct, incorrect, uncertain 중 하나입니다.
답이 없는 경우 incorrect에 포함되고, 판독 또는 판단이 불확실하면 uncertain입니다.
틀린 경우 evaluation에는 '계산 실수', '문제 이해 부족'처럼 한 줄로 12자 이내의 짧은 평가를 쓰고,
error_detail에는 어느 부분이 왜 틀렸는지 풀이 영역에 보여줄 상세 설명을 일반 텍스트로 작성하세요.
논리적으로 풀이가 이어지지 않으면 incorrect에 포함하고, evaluation을 "AI 사용 의심"으로 표시하세요.
정답이나 판단이 불확실한 경우 evaluation과 error_detail은 빈 문자열로 두세요.
marker는 문제 번호 중심의 O/X 위치입니다. underline은 실제 틀린 수식 바로 아래 선의 시작점과 끝점입니다.
밑줄이 기울어진 경우 왼쪽 아래에서 오른쪽 위 방향으로 지정하세요.
오류 위치를 확신하지 못하거나 정답이면 underline은 null로 두세요. 좌표는 페이지 왼쪽 위가 (0,0), 오른쪽 아래가 (1,1)입니다.
학생 이름이나 날짜가 보이지 않으면 빈 문자열을 쓰고, 없는 문제를 만들지 마세요.`;
const schema = {
  type: "OBJECT", required: ["student", "date", "problems"],
  properties: {
    student: { type: "STRING" }, date: { type: "STRING" },
    problems: { type: "ARRAY", items: { type: "OBJECT", required: ["number", "question", "solution", "verdict", "evaluation", "error_detail", "marker", "underline"],
      properties: { number: { type: "STRING" }, question: { type: "STRING" }, solution: { type: "STRING" },
        verdict: { type: "STRING", enum: ["correct", "incorrect", "uncertain"] }, evaluation: { type: "STRING" }, error_detail: { type: "STRING" },
        marker: { type: "OBJECT", required: ["x", "y"], properties: { x: { type: "NUMBER" }, y: { type: "NUMBER" } } },
        underline: { type: "OBJECT", nullable: true, required: ["start", "end"],
          properties: {
            start: { type: "OBJECT", required: ["x", "y"], properties: { x: { type: "NUMBER" }, y: { type: "NUMBER" } } },
            end: { type: "OBJECT", required: ["x", "y"], properties: { x: { type: "NUMBER" }, y: { type: "NUMBER" } } }
          } } } } }
  }
};

function status(message) { $("status").textContent = message; }
function setBusy(busy) {
  state.busy = busy;
  document.querySelectorAll("input, select, button").forEach((el) => { el.disabled = busy; });
  if (!busy) updateControls();
}
function updateControls() {
  const hasPages = state.pages.length > 0;
  $("previous").disabled = !hasPages || state.index === 0;
  $("next").disabled = !hasPages || state.index === state.pages.length - 1;
  const hasProblem = hasPages && state.pages[state.index].analysis.problems.length > 0;
  $("verdict").disabled = !hasProblem;
  $("move-marker").disabled = !hasProblem;
  const incorrect = hasProblem && state.pages[state.index].analysis.problems[state.selected].verdict === "incorrect";
  $("evaluation").disabled = !incorrect;
  $("move-underline").disabled = !incorrect;
  $("clear-underline").disabled = !incorrect;
  $("download").disabled = !hasPages;
}
function fail(error) { console.error(error); status(`오류: ${error.message}`); alert(`오류: ${error.message}`); }
function assertLibraries() {
  if (!window.pdfjsLib || !window.jspdf) {
    throw new Error("웹 라이브러리를 불러오지 못했습니다. 인터넷 연결이나 차단 설정을 확인하세요.");
  }
}
function validateFiles(files) {
  if (!files.length) throw new Error("파일을 선택하세요.");
  const extensions = files.map((f) => f.name.toLowerCase().split(".").pop());
  if (extensions.length === 1 && extensions[0] === "pdf") return [...files];
  if (!extensions.every((e) => ["png", "jpg", "jpeg"].includes(e))) throw new Error("PDF 한 개 또는 PNG/JPG 이미지 여러 개를 선택하세요.");
  return [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}
function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [year, month, day] = date.split("-").map(Number);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}
function suggestedDate(value) {
  const now = new Date();
  const nums = (value.match(/\d+/g) || []).map(Number);
  if (!nums.length) return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  if (nums.length === 2) nums.unshift(now.getFullYear());
  if (nums.length !== 3) return "";
  const result = `${String(nums[0]).padStart(4, "0")}-${String(nums[1]).padStart(2, "0")}-${String(nums[2]).padStart(2, "0")}`;
  return validDate(result) ? result : "";
}
async function loadFiles(files) {
  const pages = [];
  if (files[0].name.toLowerCase().endsWith(".pdf")) {
    const pdf = await pdfjsLib.getDocument({ data: await files[0].arrayBuffer() }).promise;
    try {
      if (!pdf.numPages) throw new Error("PDF에 페이지가 없습니다.");
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const viewport = page.getViewport({ scale: 2 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
        await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        pages.push(canvas);
        page.cleanup();
      }
    } finally { await pdf.destroy(); }
  } else {
    for (const file of files) {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0); bitmap.close();
      pages.push(canvas);
    }
  }
  return pages;
}
function checkAnalysis(a) {
  if (!a || typeof a.student !== "string" || typeof a.date !== "string" || !Array.isArray(a.problems)) throw new Error("Gemini 응답의 페이지 형식이 올바르지 않습니다.");
  for (const p of a.problems) {
    const validPoint = (point) => point && ["x", "y"].every((key) => Number.isFinite(point[key]) && point[key] >= 0 && point[key] <= 1);
    if (!p || !["number", "question", "solution", "evaluation", "error_detail"].every((key) => typeof p[key] === "string")
        || !["correct", "incorrect", "uncertain"].includes(p.verdict) || !p.marker
        || !validPoint(p.marker) || (p.underline !== null && (!p.underline || !validPoint(p.underline.start) || !validPoint(p.underline.end)))) {
      throw new Error("Gemini 응답의 문제 또는 표시 좌표가 올바르지 않습니다.");
    }
    if (p.evaluation.length > 12 || /[\r\n]/.test(p.evaluation)) {
      throw new Error(`${p.number}번 문제의 오답 평가가 12자를 초과하거나 줄바꿈을 포함합니다. 다시 분석하세요.`);
    }
  }
}
async function requestJson(url, options) {
  const response = await fetch(url, options);
  let data;
  try { data = await response.json(); } catch { throw new Error(`서버 응답을 읽을 수 없습니다 (HTTP ${response.status}).`); }
  if (!response.ok) throw new Error(data.error?.message || `서버 요청 실패 (HTTP ${response.status}).`);
  return data;
}
async function analyzeImage(canvas, key, model) {
  const payload = {
    contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: "image/png", data: canvas.toDataURL("image/png").split(",")[1] } }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: schema }
  };
  const data = await requestJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(payload)
  });
  const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("");
  if (!text) throw new Error("Gemini가 분석 결과를 반환하지 않았습니다.");
  let analysis;
  try { analysis = JSON.parse(text); } catch { throw new Error("Gemini가 올바른 JSON을 반환하지 않았습니다."); }
  checkAnalysis(analysis);
  return analysis;
}
async function startAnalysis() {
  if (state.busy) return;
  try {
    assertLibraries();
    const files = validateFiles(state.files);
    const key = $("api-key").value.trim();
    if (!key) throw new Error("Gemini API 키를 입력하세요.");
    if (!confirm("모든 페이지 이미지가 분석을 위해 Gemini로 전송됩니다. 계속하시겠습니까?")) return;
    const model = $("model").value;
    setBusy(true);
    status("파일을 읽는 중...");
    const images = await loadFiles(files);
    const pages = [];
    let student = "";
    for (let i = 0; i < images.length; i++) {
      status(`${i + 1} / ${images.length} 페이지 분석 중...`);
      let analysis;
      try { analysis = await analyzeImage(images[i], key, model); }
      catch (error) { throw new Error(`${i + 1}페이지 분석 실패: ${error.message}`); }
      student = analysis.student.trim() || student;
      analysis.student = student;
      analysis.date = suggestedDate(analysis.date);
      pages.push({ image: images[i], analysis });
    }
    state.pages = pages; state.index = 0; state.selected = 0; state.moving = ""; state.underlineStart = null;
    status("분석 완료: 모든 페이지와 정보를 검토하세요.");
    showPage();
  } catch (error) { fail(error); }
  finally { setBusy(false); }
}
async function selectFiles(files) {
  if (state.busy) return;
  try {
    const selected = validateFiles(files);
    state.files = selected;
    state.pages = []; state.index = 0; state.selected = 0; state.moving = ""; state.underlineStart = null; state.revision++;
    $("solutions").replaceChildren();
    for (const id of ["page", "page-next"]) {
      const canvas = $(id);
      canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    }
    $("page-next-wrap").hidden = true;
    $("page-wrap").classList.remove("active");
    $("page-next-wrap").classList.remove("active");
    $("page-label").textContent = "0 / 0";
    $("student").value = ""; $("date").value = "";
    updateControls();
    $("worksheet").value = selected[0].name.replace(/\.[^.]+$/, "");
    status(`${selected.length}개 파일 선택됨`);
    await startAnalysis();
  } catch (error) { fail(error); }
}
function savePageFields() {
  if (!state.pages.length) return;
  const a = state.pages[state.index].analysis;
  a.student = $("student").value.trim();
  a.date = $("date").value;
}
function markImage(name) {
  if (!marks[name]) {
    marks[name] = new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`${name} 표시 이미지를 불러올 수 없습니다.`));
      image.src = `marks/${name}.png`;
    });
  }
  return marks[name];
}
async function drawPage(canvas, page) {
  canvas.width = page.image.width; canvas.height = page.image.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(page.image, 0, 0);
  for (const p of page.analysis.problems) {
    let x = p.marker.x * canvas.width, y = p.marker.y * canvas.height;
    if (p.verdict === "uncertain") {
      ctx.fillStyle = "red"; ctx.font = `${Math.max(18, canvas.width / 42)}px sans-serif`; ctx.fillText("?", x, y);
      continue;
    }
    const image = await markImage(p.verdict === "correct" ? "O" : "X");
    // The transparent margins are excluded so both marks have the same visible width.
    const bounds = p.verdict === "correct" ? [18, 28, 422, 292] : [95, 13, 233, 293];
    let width = canvas.width * .125, height = width * bounds[3] / bounds[2];
    if (height > canvas.height) { width *= canvas.height / height; height = canvas.height; }
    x = Math.max(0, Math.min(canvas.width - width, x - width / 2));
    y = Math.max(0, Math.min(canvas.height - height, y - height / 2));
    ctx.drawImage(image, ...bounds, x, y, width, height);
    if (p.verdict === "incorrect") {
      if (p.underline) {
        ctx.strokeStyle = "red"; ctx.lineWidth = Math.max(2, canvas.width / 500);
        ctx.beginPath();
        const { start, end } = p.underline;
        ctx.moveTo(Math.min(start.x, end.x) * canvas.width, Math.max(start.y, end.y) * canvas.height);
        ctx.lineTo(Math.max(start.x, end.x) * canvas.width, Math.min(start.y, end.y) * canvas.height);
        ctx.stroke();
      }
      if (p.evaluation.trim()) {
        const fontSize = Math.max(12, Math.round(canvas.width / 42));
        ctx.font = `bold ${fontSize}px "Malgun Gothic", sans-serif`;
        ctx.textBaseline = "top"; ctx.fillStyle = "red"; ctx.strokeStyle = "white"; ctx.lineWidth = Math.max(2, fontSize / 5);
        const maxWidth = Math.max(1, canvas.width * .35);
        const lines = [];
        let line = "";
        for (const char of p.evaluation.trim()) {
          if (char === "\n" || (line && ctx.measureText(line + char).width > maxWidth)) {
            lines.push(line); line = char === "\n" ? "" : char;
          } else line += char;
        }
        if (line) lines.push(line);
        const textWidth = Math.min(maxWidth, Math.max(...lines.map((s) => ctx.measureText(s).width)));
        const textX = Math.max(0, Math.min(canvas.width - textWidth, x + width + fontSize / 4));
        const textY = Math.max(0, Math.min(canvas.height - lines.length * fontSize * 1.2, y));
        lines.forEach((s, i) => { ctx.strokeText(s, textX, textY + i * fontSize * 1.2); ctx.fillText(s, textX, textY + i * fontSize * 1.2); });
      }
    }
  }
}
function plainText(value) { return value.replace(/\\n/g, "\n"); }
async function renderCurrent() {
  const revision = ++state.revision;
  const start = Math.floor(state.index / 2) * 2;
  const visible = state.pages.slice(start, start + 2);
  const buffers = await Promise.all(visible.map(async (page) => {
    const buffer = document.createElement("canvas");
    await drawPage(buffer, page);
    return buffer;
  }));
  if (revision !== state.revision) return;
  buffers.forEach((buffer, index) => {
    const canvas = $(index === 0 ? "page" : "page-next");
    canvas.width = buffer.width; canvas.height = buffer.height;
    canvas.getContext("2d").drawImage(buffer, 0, 0);
  });
}
function showPage() {
  const page = state.pages[state.index];
  $("page-next-wrap").hidden = Math.floor(state.index / 2) * 2 + 1 >= state.pages.length;
  $("page-wrap").classList.toggle("active", state.index % 2 === 0);
  $("page-next-wrap").classList.toggle("active", state.index % 2 === 1);
  $("student").value = page.analysis.student; $("date").value = page.analysis.date;
  $("page-label").textContent = `${state.index + 1} / ${state.pages.length}`;
  state.selected = Math.min(state.selected, Math.max(0, page.analysis.problems.length - 1));
  const container = $("solutions"); container.replaceChildren();
  page.analysis.problems.forEach((problem, index) => {
    const box = document.createElement("article");
    box.className = `problem${index === state.selected ? " selected" : ""}`;
    box.tabIndex = 0;
    const title = document.createElement("h3"); title.textContent = `문제 ${problem.number}`;
    const solution = document.createElement("div");
    solution.className = "solution-text";
    solution.textContent = plainText(problem.solution);
    box.append(title, solution);
    if (problem.verdict === "incorrect" && problem.error_detail.trim()) {
      const detail = document.createElement("div");
      detail.className = "error-detail";
      const label = document.createElement("strong");
      label.textContent = "오답 설명";
      const text = document.createElement("div");
      text.className = "solution-text";
      text.textContent = plainText(problem.error_detail);
      detail.append(label, text);
      box.append(detail);
    }
    box.addEventListener("click", () => selectProblem(index));
    box.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectProblem(index); } });
    container.append(box);
  });
  $("verdict").value = page.analysis.problems[state.selected]?.verdict || "uncertain";
  $("evaluation").value = page.analysis.problems[state.selected]?.evaluation || "";
  updateControls();
  renderCurrent().catch(fail);
}
function selectProblem(index) {
  state.moving = ""; state.underlineStart = null;
  state.selected = index;
  [...$("solutions").children].forEach((box, i) => box.classList.toggle("selected", i === index));
  $("verdict").value = state.pages[state.index].analysis.problems[index].verdict;
  $("evaluation").value = state.pages[state.index].analysis.problems[index].evaluation;
  updateControls();
}
function validateReview() {
  savePageFields();
  if (!state.pages.length) throw new Error("먼저 분석하세요.");
  if (!$("worksheet").value.trim()) throw new Error("문제지 이름을 입력하세요.");
  for (const [i, page] of state.pages.entries()) {
    if (!page.analysis.student.trim()) throw new Error(`${i + 1}페이지의 학생 이름을 입력하세요.`);
    if (!validDate(page.analysis.date)) throw new Error(`${i + 1}페이지의 날짜를 확인하세요.`);
    if (page.analysis.problems.some((p) => p.verdict === "uncertain")) throw new Error(`${i + 1}페이지의 판정 보류 문제를 확인하세요.`);
    if (page.analysis.problems.some((p) => p.verdict === "incorrect" && !p.evaluation.trim())) throw new Error(`${i + 1}페이지의 오답 평가를 입력하세요.`);
  }
  if (!state.pages.some((p) => p.analysis.problems.length)) throw new Error("분석된 문제가 없습니다.");
}
async function downloadPdf() {
  try {
    validateReview(); assertLibraries(); setBusy(true);
    const { jsPDF } = window.jspdf;
    let pdf;
    for (const page of state.pages) {
      const canvas = document.createElement("canvas");
      await drawPage(canvas, page);
      const width = canvas.width / 2, height = canvas.height / 2;
      const orientation = width > height ? "landscape" : "portrait";
      if (!pdf) pdf = new jsPDF({ orientation, unit: "pt", format: [width, height] });
      else pdf.addPage([width, height], orientation);
      pdf.addImage(canvas.toDataURL("image/png"), "PNG", 0, 0, width, height);
    }
    pdf.save(`${$("worksheet").value.trim().replace(/[\\/:*?"<>|]/g, "_")}.pdf`);
    status("채점 PDF를 저장했습니다.");
  } catch (error) { fail(error); } finally { setBusy(false); }
}
document.addEventListener("DOMContentLoaded", () => {
  try { assertLibraries(); pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js"; }
  catch (error) { fail(error); }
  updateControls();
  $("files").addEventListener("change", (event) => { const files = [...event.target.files]; event.target.value = ""; if (files.length) selectFiles(files); });
  const drop = $("drop");
  ["dragenter", "dragover"].forEach((event) => drop.addEventListener(event, (e) => { e.preventDefault(); drop.classList.add("dragging"); }));
  ["dragleave", "drop"].forEach((event) => drop.addEventListener(event, (e) => { e.preventDefault(); drop.classList.remove("dragging"); }));
  drop.addEventListener("drop", (event) => selectFiles([...event.dataTransfer.files]));
  $("analyze").addEventListener("click", startAnalysis);
  $("previous").addEventListener("click", () => { savePageFields(); state.index--; state.selected = 0; state.moving = ""; state.underlineStart = null; showPage(); });
  $("next").addEventListener("click", () => { savePageFields(); state.index++; state.selected = 0; state.moving = ""; state.underlineStart = null; showPage(); });
  $("verdict").addEventListener("change", (event) => { state.pages[state.index].analysis.problems[state.selected].verdict = event.target.value; state.moving = ""; state.underlineStart = null; showPage(); });
  $("evaluation").addEventListener("input", (event) => { state.pages[state.index].analysis.problems[state.selected].evaluation = event.target.value; renderCurrent().catch(fail); });
  $("move-marker").addEventListener("click", () => { state.moving = "marker"; state.underlineStart = null; status("이미지에서 표시의 중심을 클릭하세요."); });
  $("move-underline").addEventListener("click", () => { state.moving = "underline"; state.underlineStart = null; status("밑줄의 시작점과 끝점을 차례로 클릭하세요."); });
  $("clear-underline").addEventListener("click", () => { state.pages[state.index].analysis.problems[state.selected].underline = null; state.moving = ""; state.underlineStart = null; renderCurrent().catch(fail); status("밑줄을 지웠습니다."); });
  function clickPage(event, offset) {
    if (state.busy || !state.pages.length) return;
    const index = Math.floor(state.index / 2) * 2 + offset;
    if (index >= state.pages.length) return;
    if (index !== state.index) {
      savePageFields(); state.index = index; state.selected = 0; state.moving = ""; state.underlineStart = null; showPage();
      return;
    }
    if (!state.moving || state.busy) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point = {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
    };
    const problem = state.pages[state.index].analysis.problems[state.selected];
    if (state.moving === "underline" && !state.underlineStart) {
      state.underlineStart = point; status("밑줄의 끝점을 클릭하세요."); return;
    }
    if (state.moving === "underline") problem.underline = { start: state.underlineStart, end: point };
    else problem.marker = point;
    state.moving = ""; state.underlineStart = null; renderCurrent().catch(fail); status("위치를 적용했습니다.");
  }
  $("page").addEventListener("click", (event) => clickPage(event, 0));
  $("page-next").addEventListener("click", (event) => clickPage(event, 1));
  $("download").addEventListener("click", downloadPdf);
});
