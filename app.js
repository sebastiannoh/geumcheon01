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
      B: { name: "102동", full: "102동 앞", color: "red", walk: data.config.walkMin.B }
    };
    const stationA = data.stations.find(s => s.seq === 14);
    const stopB = data.redLoop.stops.find(s => s.board) || data.redLoop.stops[0];
    STOP.A.latlng = [stationA.lat, stationA.lng];
    STOP.B.latlng = [stopB.lat, stopB.lng];

    let current = { buses: [], arrivals14: [], asOf: "" };
    let startedAt = Date.now();
    let timer = null;
    let paused = false;
    let lastManual = 0;

    const minText = m => String(Math.floor(m));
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
        entries.push({ marker, label, minZoom, board, top: board && letter === "A" });
      }
      data.stations.slice().sort((a, b) => Number(b.seq <= 13) - Number(a.seq <= 13)).forEach(function (s) {
        const board = s.seq === 14;
        const blueStop = s.seq >= 14 && s.seq <= 17;
        addStop(s.lat, s.lng, blueStop ? "station-blue" : "station-green", board, "A",
          board ? "타는 곳 \u00B7 5단지" : s.shortName + (s.seq === 15 ? "(회차)" : ""),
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
        const text = r.estimate.minutes != null ? `${r.estimate.estimated ? "약 " : ""}${minText(r.estimate.minutes)}분` : r.entering ? "단지 진입" : "";
        item.append(el("span", "dg-bus-eta", text));
      }
      return item;
    }

    // ---------- 계산 결과를 한 번에 모으기 ----------
    function buildRows() {
      const ctx = { ...data, arrivals14: current.arrivals14 };
      return current.buses.map(function (bus) {
        const color = BusLogic.classify(bus.plate, data.vehicles);
        const seq = BusLogic.locate(bus, data.stations);
        const station = data.stations.find(s => s.seq === seq);
        const estimate = BusLogic.estimate(bus, ctx);
        const state = estimate.minutes != null ? BusLogic.rowState(estimate.minutes, estimate.stop, data.config) : null;
        return { bus, color, seq, station, estimate, state, entering: color === "red" && seq === 13 };
      });
    }

    function showBuses(rows) {
      busLayer.clearLayers();
      rows.forEach(function (row) {
        const mine = isPicked(row.bus);
        const goingDown = row.seq != null && row.seq >= 18;
        const marker = L.marker([row.bus.lat, row.bus.lng], {
          pane: "busPane", zIndexOffset: mine ? 3000 : goingDown ? 1000 : 2000,
          icon: L.divIcon({ className: "bus-icon", html: busIconHtml(row.color, row.bus.plate, mine), iconSize: [34, 46], iconAnchor: [17, 16] })
        });
        let label = `${plateOf(row.bus)}번 \u00B7 ${row.station ? row.station.name : "위치 확인 안 됨"}`;
        if (goingDown) { label += " \u00B7 독산역 쪽으로 내려가는 중"; marker.setOpacity(0.45); }
        if (mine) label += " \u00B7 위 카드의 버스";
        if (row.entering) { label = `${plateOf(row.bus)}번 \u00B7 단지 안으로 들어가는 중(위치 멈춤)`; marker.setOpacity(0.6); }
        if (row.estimate.minutes != null) label += ` \u00B7 ${row.estimate.estimated ? "약 " : ""}${minText(row.estimate.minutes)}분 뒤`;
        marker.bindPopup(el("div", "", label));
        marker.addTo(busLayer);
      });
    }

    // ---------- 추천 카드 ----------
    function showHero(advice) {
      $("hero").className = "card hero" + (advice.best ? " " + advice.best : "");
      const chip = $("hero-chip");
      chip.className = "hero-chip";
      if (!advice.best) {
        $("hero-label").textContent = "지금 출발하면";
        $("hero-title").textContent = "탈 만한 버스가 안 보여요";
        $("hero-meta").textContent = "잠시 뒤 다시 확인해 주세요";
        chip.textContent = "";
        return;
      }
      const choice = advice[advice.best];
      const stop = STOP[advice.best];
      $("hero-label").textContent = advice.best === "A" ? "파랑 버스가 먼저 와요" : "빨강 버스가 먼저 와요";
      $("hero-title").replaceChildren(
        document.createTextNode(advice.best === "A" ? "5단지 정류장으로 " : "102동 앞으로 "),
        el("span", "", `${choice.estimated ? "약 " : ""}${minText(choice.minutes)}분 뒤`)
      );
      $("hero-meta").textContent = `${choice.plate}번 \u00B7 도보 ${stop.walk}분`;
      chip.textContent = choice.hurry ? "서두르면 탈 수 있어요" : `여유 ${minText(choice.slackMin)}분`;
      if (choice.hurry) chip.classList.add("hurry");
    }

    function showCompare(advice, rows) {
      const box = $("compare");
      box.replaceChildren();
      const labels = { ok: "탈 수 있음", hurry: "서둘러요", dim: "못 타요" };
      ["A", "B"].forEach(function (key) {
        const stop = STOP[key];
        const card = el("button", `opt ${key}${advice.best === key ? " best" : ""}`);
        const head = el("div", "opt-head");
        head.append(el("i", "dot " + stop.color), document.createTextNode(key === "A" ? "파랑 버스" : "빨강 버스"));
        card.append(head, el("div", "opt-walk", `${stop.name} \u00B7 도보 ${stop.walk}분`));
        if (advice.best === key) card.append(el("span", "pick", "추천"));
        const mine = rows.filter(r => r.estimate.stop === key && r.estimate.minutes != null && r.state !== "dim")
          .sort((a, b) => a.estimate.minutes - b.estimate.minutes).slice(0, 1);
        const entering = [];
        if (!mine.length && !entering.length) card.append(el("div", "opt-none", "탈 만한 차 없음"));
        mine.forEach(function (r) {
          const item = el("div", "bus-row" + (r.state === "dim" ? " dim" : ""));
          const top = el("div", "bus-top");
          const time = el("b", "", (r.estimate.estimated ? "약 " : "") + minText(r.estimate.minutes));
          time.append(el("small", "", "분 뒤"));
          top.append(el("span", "bus-no", plateOf(r.bus)), time);
          const bottom = el("div", "bus-bottom");
          bottom.append(el("span", "bus-where", r.station ? r.station.shortName : "위치 확인 안 됨"), el("span", "tag " + r.state, labels[r.state]));
          item.append(top, bottom);
          card.append(item);
        });
        entering.forEach(function (r) {
          const item = el("div", "bus-row");
          const top = el("div", "bus-top");
          top.append(el("span", "bus-no", plateOf(r.bus)));
          const bottom = el("div", "bus-bottom");
          bottom.append(el("span", "bus-where", "단지 안으로 들어가는 중"), el("span", "tag dim", "위치 멈춤"));
          item.append(top, bottom);
          card.append(item);
        });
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
          return { label: s.seq === 14 ? "5\uB2E8\uC9C0" : s.shortName + (s.seq === 15 ? "(\uD68C\uCC28)" : ""), board: s.seq === 14, buses: entry.buses };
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
      const advice = BusLogic.advise(current.buses, { ...data, arrivals14: current.arrivals14 });
      picked = ["A", "B"].filter(key => advice[key]).map(key => advice[key].plate);
      showHero(advice);
      showCompare(advice, rows);
      showBuses(rows);
      showDiagram(BusLogic.diagramRows(current.buses, { ...data, arrivals14: current.arrivals14 }));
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

    async function getData() {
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
          fail(payload.error === "quota" ? "오늘 조회 한도를 다 썼어요." : "버스 정보를 못 받았어요. 버스 앱으로 확인해 주세요.");
          return false;
        }
        current = { ...payload, isMock: false };
        fail("");
        render();
        return true;
      } catch (error) {
        fail("버스 정보를 못 받았어요. 버스 앱으로 확인해 주세요.");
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
      if (now - lastManual >= 5000) { lastManual = now; ok = await getData(); }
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

    drawMap();
    $("tab-map").addEventListener("click", () => selectTab("map"));
    $("tab-diagram").addEventListener("click", () => selectTab("diagram"));
    $("refresh").addEventListener("click", onRefresh);
    $("banner").addEventListener("click", onRefresh);
    if (location.hash === "#diagram") selectTab("diagram");
    getData();
    startAutoRefresh();
  })();
