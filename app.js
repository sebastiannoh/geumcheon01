(function () {
    "use strict";
    const data = window.BUS_DATA;
    const $ = id => document.getElementById(id);
    const el = function (tag, cls, text) {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      return node;
    };
    const STOP = {
      A: { name: "5단지", full: "벽산아파트5단지", color: "blue", walk: data.config.walkMin.A },
      C: { name: "벽산1단지입구", full: "벽산1단지입구", color: "blue", walk: data.config.walkMin.C },
      B: { name: "102동", full: "102동 앞", color: "red", walk: data.config.walkMin.B }
    };
    const stationA = data.stations.find(s => s.seq === 14);
    const stationC = data.stations.find(s => s.seq === 16);
    STOP.C.latlng = [stationC.lat, stationC.lng];
    const stopB = data.redLoop.stops.find(s => s.board) || data.redLoop.stops[0];
    STOP.A.latlng = [stationA.lat, stationA.lng];
    STOP.B.latlng = [stopB.lat, stopB.lng];

    let current = { buses: [], arrivals14: [], arrivals16: [], asOf: "" };
    let startedAt = Date.now();
    let timer = null;
    let paused = false;
    let lastManual = 0;
    let inflight = null;

    const minText = m => String(Math.round(m));
    const plateOf = bus => (/^\d{4}$/.test(String(bus.plate)) ? String(bus.plate) : "");

    // ---------- 지도 ----------
    const map = L.map("map", { zoomControl: false, attributionControl: false, zoomSnap: 0.25, fadeAnimation: false });
    map.createPane("busPane").style.zIndex = 700;
    const busLayer = L.layerGroup().addTo(map);

    function drawMap() {
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png").addTo(map);
      map.fitBounds(L.latLngBounds(data.routePath).pad(0.08), { animate: false });
      const routeLayer = L.layerGroup().addTo(map);
      const arrowPane = map.createPane("routeArrowPane");
      arrowPane.style.zIndex = 450;
      arrowPane.style.pointerEvents = "none";
      function redrawRoutes() {
        routeLayer.clearLayers();
        const zoom = map.getZoom();
        if (!Number.isFinite(zoom)) return;
        const mpp = BusLogic.metersPerPixel(37.4585, zoom);
        function addLine(path, color, dashed) {
          const shifted = BusLogic.offsetPath(path, 3.5 * mpp);
          const options = dashed ? { dashArray: "8 6" } : {};
          L.polyline(shifted, { ...options, color: "#fff", weight: 9 }).addTo(routeLayer);
          L.polyline(shifted, { ...options, color: color, weight: 6 }).addTo(routeLayer);
          if (zoom < 13.5) return;
          BusLogic.arrowPoints(shifted, 56 * mpp, 28 * mpp).forEach(function (point) {
            if (!Number.isFinite(point.bearing)) return;
            const rotation = Math.round((point.bearing - 90) * 10) / 10;
            L.marker([point.lat, point.lng], {
              pane: "routeArrowPane", interactive: false, keyboard: false,
              icon: L.divIcon({ className: "route-arrow-icon", html: `<span class="route-arrow" style="transform:rotate(${rotation}deg)">\u203A</span>`, iconSize: [12, 12], iconAnchor: [6, 6] })
            }).addTo(routeLayer);
          });
        }
        addLine(data.pathUp, "#1faa4b", false);
        addLine(data.pathDown, "#1faa4b", false);
        addLine(data.pathBlueLoop, "#1f5fd6", false);
        addLine(data.redLoop.path, "#e02020", data.redLoop.estimated);
      }
      map.on("zoomend", redrawRoutes);
      redrawRoutes();

      map.createPane("stationPane").style.zIndex = 650;
      const entries = [];
      function addStop(lat, lng, colorClass, board, letter, label, popup, minZoom) {
        const size = board ? 26 : 12;
        const icon = el("span", `station-icon ${colorClass}${board ? " station-board" : ""}`, board ? letter : null);
        const marker = L.marker([lat, lng], {
          pane: "stationPane", zIndexOffset: board ? 500 : 0,
          icon: L.divIcon({ className: "station-icon-wrap", html: icon.outerHTML, iconSize: [size, size], iconAnchor: [size / 2, size / 2] })
        }).addTo(map);
        marker.bindPopup(el("div", "", popup));
        entries.push({ marker, label, minZoom, board, top: board && letter !== "C" });
      }
      data.stations.slice().sort((a, b) => Number(b.seq <= 13) - Number(a.seq <= 13)).forEach(function (s) {
        const board = s.seq === 14 || s.seq === 16;
        const blueStop = s.seq >= 14 && s.seq <= 17;
        addStop(s.lat, s.lng, blueStop ? "station-blue" : "station-green", board, s.seq === 16 ? "C" : "A",
          board ? "타는 곳 \u00B7 " + (s.seq === 14 ? "5단지" : "1단지입구") : s.shortName + (s.seq === 15 ? "(회차)" : ""),
          s.name + (s.arsId ? " \u00B7 " + s.arsId : ""), s.seq >= 18 ? 16 : 15);
      });
      data.redLoop.stops.forEach(function (s) {
        const board = s.board === true;
        addStop(s.lat, s.lng, "station-red", board, "B",
          board ? "타는 곳 \u00B7 102동" : s.name + (s.turnaround ? "(회차)" : ""),
          s.name + " (전산에 없는 정류소, 위치는 대략)", 15);
      });
      function updateLabels() {
        const zoom = map.getZoom();
        entries.forEach(function (entry) {
          entry.marker.unbindTooltip();
          if (entry.board || zoom >= entry.minZoom) {
            entry.marker.bindTooltip(entry.label, { permanent: true, direction: entry.top ? "top" : "bottom", offset: [0, entry.top ? -14 : entry.board ? 14 : 8], className: "station-label" + (entry.board ? " board" : "") });
          }
        });
      }
      map.on("zoomend", updateLabels);
      updateLabels();
      map.fitBounds(L.featureGroup(entries.map(e => e.marker)).getBounds(), { animate: false, padding: [26, 26] });
    }

    const BUS_COLORS = { blue: "#1f5fd6", red: "#e02020", unknown: "#777" };
    // 지도와 노선도가 함께 쓰는 버스 정면 그림(허용된 색만 사용)
    function busSvg(color, width, height) {
      const c = BUS_COLORS[color] || BUS_COLORS.unknown;
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 26 28" aria-hidden="true"><rect x="3" y="1" width="20" height="24" rx="5" fill="${c}" stroke="#fff" stroke-width="2"/><rect x="1" y="9" width="3" height="5" rx="1" fill="${c}" stroke="#fff"/><rect x="22" y="9" width="3" height="5" rx="1" fill="${c}" stroke="#fff"/><rect x="7" y="3" width="12" height="2" rx="1" fill="#fff"/><rect x="6" y="6" width="14" height="8" rx="2" fill="#eaf8ff"/><circle cx="7" cy="19" r="1.5" fill="#fff4a8"/><circle cx="19" cy="19" r="1.5" fill="#fff4a8"/><rect x="10" y="17" width="6" height="3" rx="1" fill="#fff"/><rect x="4" y="21" width="3" height="5" rx="1" fill="#333"/><rect x="19" y="21" width="3" height="5" rx="1" fill="#333"/></svg>`;
    }
    let picked = [];
    function isPicked(bus) { return picked.includes(String(bus.plate)); }
    function busIconHtml(color, plate, pickedBus) {
      const c = BUS_COLORS[color] || BUS_COLORS.unknown;
      const p = /^\d{4}$/.test(String(plate)) ? String(plate) : "";
      return `<span class="bus-front${pickedBus ? " picked" : ""}">${busSvg(color, 26, 28)}<span class="bus-plate" style="--bus-color:${c}${p ? "" : ";display:none"}">${p}</span></span>`;
    }
    // 노선도 한 줄에 놓는 버스: 그림 + 번호 + 남은 시간(글자)
    function diagramBus(r, withTime) {
      const item = el("span", `dg-bus ${r.color}${r.state === "dim" ? " faded" : ""}${withTime ? "" : " short"}${isPicked(r.bus) ? " picked" : ""}`);
      const icon = el("span", "dg-bus-icon");
      const svgDocument = new DOMParser().parseFromString(busSvg(r.color, 22, 24), "image/svg+xml");
      icon.append(document.importNode(svgDocument.documentElement, true));
      item.append(icon, el("span", "dg-bus-no", plateOf(r.bus)));
      if (withTime) {
        const text = r.estimate.soon ? "곧 도착" : r.estimate.minutes != null ? `${r.estimate.estimated ? "약 " : ""}${minText(r.estimate.minutes)}분` : r.entering ? "단지 진입" : "";
        item.append(el("span", "dg-bus-eta", text));
      }
      return item;
    }

    // ---------- 계산 결과를 한 번에 모으기 ----------
    function buildRows() {
      const ctx = { ...data, arrivals14: current.arrivals14, arrivals16: current.arrivals16 || [], asOf: current.asOf };
      return current.buses.map(function (bus) {
        const color = BusLogic.classify(bus.plate, data.vehicles);
        const seq = BusLogic.locate(bus, data.stations);
        const station = data.stations.find(s => s.seq === seq);
        // 타는 곳 도착 시간(estimates)의 첫 값을 씁니다. 14~15번 파랑 버스는 1단지입구 시간이 나옵니다.
        // 시간이 없는 경우(예: 위치가 멈춘 빨강 버스)는 estimate의 안내 문구를 그대로 씁니다.
        const estimate = BusLogic.estimates(bus, ctx)[0] || BusLogic.estimate(bus, ctx);
        const state = estimate.minutes != null ? BusLogic.rowState(estimate.minutes, estimate.stop, data.config) : null;
        return { bus, color, seq, station, estimate, state, entering: color === "red" && seq === 13 };
      });
    }

    function showBuses(rows) {
      busLayer.clearLayers();
      const inside = [];
      rows.forEach(function (row) {
        // 벽산1단지입구(16번)를 지난 버스와 내려가는 버스는 그리지 않습니다.
        if (row.seq != null && row.seq >= 16) return;
        // 단지 안으로 들어가 위치가 멈춘 빨강 버스는 버스 그림 대신 글자표로 모읍니다.
        // 최근 위치인지는 계산(logic.js)과 같은 함수로 판단합니다. 시각을 알 수 없으면 멈춘 것으로 봅니다.
        if (row.entering && !BusLogic.isFresh(row.bus, current.asOf)) { inside.push(plateOf(row.bus)); return; }
        const mine = isPicked(row.bus);
        const marker = L.marker([row.bus.lat, row.bus.lng], {
          pane: "busPane", zIndexOffset: mine ? 3000 : 2000,
          icon: L.divIcon({ className: "bus-icon", html: busIconHtml(row.color, row.bus.plate, mine), iconSize: [34, 46], iconAnchor: [17, 16] })
        });
        let label = row.entering
          ? `${plateOf(row.bus)}번 \u00B7 동일여고를 지나 단지로 들어가는 중`
          : `${plateOf(row.bus)}번 \u00B7 ${row.station ? row.station.name : "위치 확인 안 됨"}`;
        if (mine) label += " \u00B7 위 카드의 버스";
        if (row.estimate.soon) label += " \u00B7 곧 102동 도착";
        else if (row.estimate.minutes != null) {
          const where = STOP[row.estimate.stop] ? `${STOP[row.estimate.stop].name} ` : "";
          label += ` \u00B7 ${where}${row.estimate.estimated ? "약 " : ""}${minText(row.estimate.minutes)}분 뒤`;
        }
        marker.bindPopup(el("div", "", label));
        marker.addTo(busLayer);
      });
      const plates = inside.filter(Boolean);
      if (plates.length) {
        const stops = data.redLoop.stops;
        const center = [stops.reduce((sum, s) => sum + s.lat, 0) / stops.length, stops.reduce((sum, s) => sum + s.lng, 0) / stops.length];
        const chip = L.marker(center, {
          pane: "busPane", zIndexOffset: 1500,
          icon: L.divIcon({ className: "inside-chip-wrap", html: `<span class="inside-chip">${plates.join(", ")} 단지 안</span>`, iconSize: [0, 0] })
        });
        chip.bindPopup(el("div", "", `${plates.join(", ")}번 \u00B7 단지 안으로 들어간 빨강 버스예요. 단지 안에서는 위치가 갱신되지 않아 정확한 위치는 알 수 없어요.`));
        chip.addTo(busLayer);
      }
    }

    // ---------- 추천 카드 ----------
    function showHero(advice) {
      $("hero").className = "card hero" + (advice.best ? (STOP[advice.best].color === "blue" ? " A" : " B") : "");
      const chip = $("hero-chip");
      chip.className = "hero-chip";
      if (!advice.best) {
        $("hero-label").textContent = "지금 출발하면";
        $("hero-title").textContent = "올라오는 버스가 안 보여요";
        $("hero-meta").textContent = "잠시 뒤 다시 확인해 주세요";
        chip.textContent = "";
        return;
      }
      const choice = advice[advice.best];
      const stop = STOP[advice.best];
      $("hero-label").textContent = stop.color === "blue" ? "파랑 버스가 먼저 와요" : "빨강 버스가 먼저 와요";
      $("hero-title").replaceChildren(
        document.createTextNode({ A: "5단지 정류장으로 ", C: "벽산1단지입구로 ", B: "102동 앞으로 " }[advice.best]),
        el("span", "", choice.soon ? "곧 도착" : `${choice.estimated ? "약 " : ""}${minText(choice.minutes)}분 뒤`)
      );
      $("hero-meta").textContent = `${choice.plate}번` + (stop.walk != null ? ` \u00B7 도보 ${stop.walk}분` : "");
      chip.textContent = BusLogic.STATE_LABELS[choice.state];
      if (choice.state !== "ok") chip.classList.add(choice.state);
    }

    function showCompare(advice, rows) {
      const box = $("compare");
      box.replaceChildren();
      const labels = BusLogic.STATE_LABELS;
      ["A", "C", "B"].forEach(function (key) {
        const stop = STOP[key];
        const choice = advice[key];
        const card = el("button", `opt ${stop.color === "blue" ? "A" : "B"}${advice.best === key ? " best" : ""}`);
        const left = el("div", "opt-left");
        const head = el("div", "opt-head");
        head.append(el("i", "dot " + stop.color), document.createTextNode(`${stop.color === "blue" ? "파랑" : "빨강"} \u00B7 ${stop.name}`));
        if (stop.walk != null) head.append(el("span", "opt-walk", `도보 ${stop.walk}분`));
        if (advice.best === key) head.append(el("span", "pick", "먼저 도착"));
        left.append(head);
        const right = el("div", "opt-right");
        if (!choice) {
          left.append(el("div", "opt-none", "올라오는 차 없음"));
        } else {
          const row = rows.find(r => String(r.bus.plate) === choice.plate);
          const info = el("div", "opt-bus");
          info.append(el("span", "bus-no", choice.plate), el("span", "bus-where", row && row.station ? row.station.shortName : "위치 확인 안 됨"));
          left.append(info);
          const time = el("b", "opt-time", choice.soon ? "곧 도착" : (choice.estimated ? "약 " : "") + minText(choice.minutes));
          if (!choice.soon) time.append(el("small", "", "분 뒤"));
          right.append(time, el("span", "tag " + choice.state, labels[choice.state]));
        }
        card.append(left, right);
        card.addEventListener("click", function () {
          selectTab("map");
          map.flyTo(stop.latlng, 16, { duration: 0.6 });
        });
        box.append(card);
      });
    }

    // ---------- 노선도 ----------
    function showDiagram(diagram) {
      const box = $("diagram");
      box.replaceChildren(el("p", "dg-title", "아래(독산역)에서 위(단지)로 올라와요 \u2191"));
      const cols = el("div", "dg-cols");
      function busChips(list) {
        const buses = el("div", "dg-buses");
        list.forEach(function (r) { buses.append(diagramBus(r, false)); });
        return buses;
      }
      function column(key, title, stops) {
        const col = el("div", "dg-col " + key);
        col.append(el("div", "dg-col-title", title));
        col.append(el("div", "dg-back", "\u21A9 동일여고로 돌아와 내려감"));
        stops.slice().reverse().forEach(function (stop, index) {
          const row = el("div", "dg-row" + (index === 0 ? " first" : ""));
          const name = el("div", "dg-name" + (stop.board ? " board" : ""), stop.label);
          if (stop.board) name.append(el("span", "dg-board", "타는 곳"));
          row.append(el("div", "dg-rail"), name, busChips(stop.buses));
          col.append(row);
        });
        return col;
      }
      cols.append(
        column("A", "\uD30C\uB791 \uB178\uC120", diagram.blue.map(function (entry) {
          const s = entry.station;
          return { label: s.seq === 14 ? "5\uB2E8\uC9C0" : s.shortName + (s.seq === 15 ? "(\uD68C\uCC28)" : ""), board: s.seq === 14 || s.seq === 16, buses: s.seq >= 16 ? [] : entry.buses };
        })),
        column("B", "\uBE68\uAC15 \uB178\uC120 (\uB2E8\uC9C0 \uC548 \u00B7 \uB300\uB7B5)", diagram.red.map(function (entry) {
          const s = entry.stop;
          return { label: s.name + (s.turnaround ? "(\uD68C\uCC28)" : ""), board: s.board === true, buses: entry.buses };
        }))
      );
      box.append(cols);
      const up = diagram.up.slice().reverse();
      up.forEach(function (entry, index) {
        const s = entry.station;
        const row = el("div", "dg-row" + (index === up.length - 1 ? " last" : ""));
        const buses = el("div", "dg-buses");
        entry.buses.forEach(function (r) { buses.append(diagramBus(r, true)); });
        row.append(el("div", "dg-rail"), el("div", "dg-name", s.shortName), buses);
        box.append(row);
      });
    }

    // ---------- 화면 갱신 ----------
    function render() {
      const rows = buildRows();
      const advice = BusLogic.advise(current.buses, { ...data, arrivals14: current.arrivals14, arrivals16: current.arrivals16 || [], asOf: current.asOf });
      picked = ["A", "C", "B"].filter(key => advice[key]).map(key => advice[key].plate);
      showHero(advice);
      showCompare(advice, rows);
      showBuses(rows);
      showDiagram(BusLogic.diagramRows(current.buses, { ...data, arrivals14: current.arrivals14, arrivals16: current.arrivals16 || [], asOf: current.asOf }));
      if (!loading) $("asof").textContent = current.asOf ? current.asOf.slice(11, 19) : "--:--:--";
      updateStatus();
    }

    function updateStatus() {
      const old = !current.isMock && current.asOf && Date.now() - Date.parse(current.asOf) > 120000;
      const live = $("live");
      live.textContent = current.isMock ? "연습용" : "실시간";
      live.classList.toggle("live", !current.isMock && !old && !paused);
      $("banner").hidden = !(paused || old);
      $("banner-text").textContent = paused ? "자동 갱신이 멈췄어요. 탭해서 계속 보기" : "자료가 오래됐어요. 탭해서 새로고침";
    }

    function fail(message) { $("error").textContent = message; }

    // 요청이 진행 중이면 새로 보내지 않고 진행 중인 요청의 결과를 함께 기다립니다.
    function getData() {
      if (inflight) return inflight;
      inflight = loadData().finally(function () { inflight = null; });
      return inflight;
    }

    // 오늘 조회 한도를 다 쓰면 30초 자동 갱신을 멈춥니다(새로고침 버튼은 그대로 쓸 수 있어요).
    function stopForQuota() {
      clearInterval(timer);
      timer = null;
      paused = true;
    }

    async function loadData() {
      const proxyUrl = window.BUS_SITE.proxyUrl;
      if (!proxyUrl || location.search.includes("mock=1")) {
        current = { ...window.BUS_MOCK, isMock: true };
        fail("");
        render();
        return true;
      }
      try {
        const response = await fetch(proxyUrl);
        const payload = BusLogic.normalize(await response.json());
        if (!payload.ok) {
          if (payload.error === "quota") stopForQuota();
          fail(payload.error === "quota" ? "오늘 조회 한도를 다 썼어요." : "버스 정보를 못 받았어요. 버스 앱으로 확인해 주세요.");
          updateStatus();
          return false;
        }
        current = { ...payload, isMock: false };
        fail("");
        render();
        return true;
      } catch (error) {
        fail("버스 정보를 못 받았어요. 버스 앱으로 확인해 주세요.");
        updateStatus();
        return false;
      }
    }

    // ---------- 새로고침 표시 ----------
    let loading = false;
    let toastTimer = null;
    function setLoading(on) {
      loading = on;
      $("refresh").classList.toggle("loading", on);
      document.body.classList.toggle("loading", on);
      $("asof").textContent = on ? "불러오는 중" : (current.asOf ? current.asOf.slice(11, 19) : "--:--:--");
    }
    function toast(message) {
      const box = $("toast");
      box.textContent = message;
      box.classList.add("show");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { box.classList.remove("show"); }, 2500);
    }

    function startAutoRefresh() {
      clearInterval(timer);
      startedAt = Date.now();
      paused = false;
      updateStatus();
      timer = setInterval(function () {
        if (document.visibilityState !== "visible") return;
        if (Date.now() - startedAt >= 600000) {
          clearInterval(timer);
          paused = true;
          updateStatus();
          return;
        }
        getData();
      }, 30000);
    }

    async function onRefresh() {
      if (loading) return;
      if (paused) startAutoRefresh();
      const before = current.asOf;
      setLoading(true);
      const shown = new Promise(function (resolve) { setTimeout(resolve, 700); });
      const now = Date.now();
      let ok = true;
      if (now - lastManual >= 5000) {
        lastManual = now;
        ok = await getData();
        // 새로고침에 성공하면 30초 자동 갱신을 처음부터 다시 셉니다(10분 뒤에는 전처럼 멈춥니다).
        if (ok) startAutoRefresh();
      }
      await shown;
      setLoading(false);
      if (!ok) toast("버스 정보를 못 받았어요");
      else if (current.isMock) toast("연습용 화면이에요");
      else if (current.asOf === before) toast("아직 같은 정보예요. 30초쯤 뒤에 바뀌어요");
      else toast("새 정보로 바꿨어요");
    }

    function selectTab(name) {
      const isMap = name === "map";
      $("tab-map").setAttribute("aria-selected", String(isMap));
      $("tab-diagram").setAttribute("aria-selected", String(!isMap));
      $("panel-map").hidden = !isMap;
      $("panel-diagram").hidden = isMap;
      if (isMap) map.invalidateSize();
    }

    // 더 새로운 화면이 올라와 있으면(휴대폰이 예전 첫 화면을 기억하고 있을 때) 새 주소로 다시 엽니다.
    (function checkVersion() {
      const meta = document.querySelector('meta[name="app-version"]');
      const mine = meta ? meta.content : "DEV";
      if (mine === "DEV") return;
      fetch("version.txt?t=" + Date.now(), { cache: "no-store" }).then(function (response) {
        return response.ok ? response.text() : "";
      }).then(function (text) {
        const latest = text.trim();
        // 둘 다 14자리 숫자라 글자 비교로 순서를 알 수 있습니다. 같거나 더 예전이면 다시 열지 않습니다.
        if (!/^\d{14}$/.test(latest) || latest <= mine) return;
        const params = new URLSearchParams(location.search);
        if (params.get("r") === latest) return;
        params.set("r", latest);
        location.replace(location.pathname + "?" + params.toString() + location.hash);
      }).catch(function () {});
    })();

    drawMap();
    $("tab-map").addEventListener("click", () => selectTab("map"));
    $("tab-diagram").addEventListener("click", () => selectTab("diagram"));
    $("refresh").addEventListener("click", onRefresh);
    $("banner").addEventListener("click", onRefresh);
    // 화면이 다시 보이면 자료가 오래됐는지 바로 다시 표시합니다.
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") updateStatus();
    });
    if (location.hash === "#diagram") selectTab("diagram");
    getData();
    startAutoRefresh();
  })();
