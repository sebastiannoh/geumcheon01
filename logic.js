(function (root) {
  "use strict";

  // 차량 번호 뒤 네 자리로 운행 색을 찾습니다.
  function classify(plateLast4, vehicles) {
    const key = String(plateLast4);
    return vehicles && Object.prototype.hasOwnProperty.call(vehicles, key) ? vehicles[key] : "unknown";
  }

  // 마지막 통과 정류소 ID에 맞는 순번을 찾습니다.
  function locate(bus, stations) {
    const station = stations.find(item => String(item.id) === String(bus.lastStnId));
    return station ? station.seq : null;
  }

  // 위치 정보가 이 시간(초)보다 오래 안 바뀌면 단지 안으로 들어가 멈춘 것으로 봅니다.
  const STALE_SECONDS = 90;

  // 위치 정보가 마지막으로 바뀐 뒤 지난 시간(초). 시각을 읽을 수 없으면 null.
  function positionAge(bus, asOf) {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String((bus && bus.dataTm) || ""));
    const now = Date.parse(asOf);
    if (!m || !Number.isFinite(now)) return null;
    const then = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`);
    return Number.isFinite(then) ? (now - then) / 1000 : null;
  }

  // 위치가 최근(STALE_SECONDS 이내)에 바뀌었는지. 시각을 알 수 없으면 "최근 아님"으로 봅니다.
  // 계산(estimate)과 지도(단지 안 글자표)가 모두 이 함수로 판단합니다.
  function isFresh(bus, asOf) {
    const age = positionAge(bus, asOf);
    return age != null && age <= STALE_SECONDS;
  }

  // 색과 위치, 도착 예측을 이용해 정류장 도착 시간을 계산합니다.
  function estimate(bus, data) {
    const color = classify(bus.plate, data.vehicles);
    const seq = locate(bus, data.stations);
    const none = { stop: null, minutes: null, estimated: false, note: "" };

    if (color === "blue" && seq >= 1 && seq <= 13) {
      const arrival = (data.arrivals14 || []).find(item => String(item.plate) === String(bus.plate));
      if (arrival && Number.isFinite(Number(arrival.seconds))) {
        return { stop: "A", minutes: Number(arrival.seconds) / 60, estimated: false, note: "" };
      }
      const minutes = data.eta.to14_blue[String(seq)];
      return minutes == null ? none : { stop: "A", minutes, estimated: true, note: "" };
    }

    if (color === "red" && seq >= 1 && seq <= 12) {
      const minutes = data.eta.to13_all[String(seq)];
      return minutes == null ? none : {
        stop: "B", minutes: minutes + data.eta.red_13_to_102dong_min, estimated: true, note: ""
      };
    }
    if (color === "red" && seq === 13) {
      // 동일여고를 막 지나 아직 위치가 갱신되는 빨강 버스는 곧 102동에 도착하는 차로 봅니다.
      if (isFresh(bus, data.asOf)) {
        return { stop: "B", minutes: 1, estimated: true, soon: true, note: "" };
      }
      return { stop: "B", minutes: null, estimated: true, note: "단지 안으로 들어가는 중" };
    }
    return none;
  }

  // 한 버스가 닿는 타는 곳을 모두 돌려줍니다.
  // A = 5단지(파랑), C = 벽산1단지입구(파랑), B = 102동 앞(빨강).
  function estimates(bus, data) {
    const first = estimate(bus, data);
    const list = first.stop && first.minutes != null ? [first] : [];
    const table = data.eta.to16_blue;
    const seq = locate(bus, data.stations);
    if (table && classify(bus.plate, data.vehicles) === "blue" && seq >= 1 && seq <= 15) {
      // 1단지입구(16번) 공식 도착 예측이 있으면 그 값을 먼저 씁니다(파랑 버스만 여기 옵니다).
      const official = (data.arrivals16 || []).find(item => String(item.plate) === String(bus.plate));
      if (official && Number.isFinite(Number(official.seconds))) {
        list.push({ stop: "C", minutes: Number(official.seconds) / 60, estimated: false, note: "" });
        return list;
      }
      let minutes = table[String(seq)];
      // 5단지 공식 도착 예측이 있으면 거기에 5단지에서 1단지입구까지 걸리는 시간을 더합니다.
      if (first.stop === "A" && !first.estimated && table["14"] != null) minutes = first.minutes + table["14"];
      if (minutes != null) list.push({ stop: "C", minutes: minutes, estimated: true, note: "" });
    }
    return list;
  }

  // 타는 곳마다 가장 먼저 도착하는 차를 고르고(탈 수 있는지와 상관없이) 상태와 문구를 만듭니다.
  function advise(buses, data) {
    const choices = { A: null, C: null, B: null };
    for (const bus of buses) for (const result of estimates(bus, data)) {
      const walk = data.config.walkMin[result.stop];
      const state = rowState(result.minutes, result.stop, data.config);
      const choice = {
        plate: String(bus.plate), minutes: result.minutes,
        slackMin: result.minutes - walk, hurry: state === "hurry", state: state,
        estimated: result.estimated, soon: result.soon === true
      };
      if (!choices[result.stop] || choice.minutes < choices[result.stop].minutes) choices[result.stop] = choice;
    }
    let best = null;
    for (const key of ["A", "C", "B"]) {
      if (choices[key] && (!best || choices[key].minutes < choices[best].minutes)) best = key;
    }
    let text = "올라오는 버스가 안 보여요";
    if (best) {
      const choice = choices[best];
      const location = { A: "\uD83D\uDD35 5단지", C: "\uD83D\uDD35 벽산1단지입구", B: "\uD83D\uDD34 102동" }[best];
      const timing = choice.soon ? "곧 도착" : `${choice.estimated ? "약 " : ""}${Math.round(choice.minutes)}분 뒤`;
      text = `${location} ${choice.plate}번 ${timing} \u00B7 ${STATE_LABELS[choice.state]}`;
    }
    return { A: choices.A, B: choices.B, C: choices.C, best, text };
  }

  // 창구 응답이 약속한 JSON 모양인지 검사하고 필요한 필드만 돌려줍니다.
  function normalize(payload) {
    if (!payload || typeof payload !== "object") return { ok: false, reason: "응답이 객체가 아닙니다" };
    if (payload.ok === false && ["bus_api_error", "quota", "server_error"].includes(payload.error)) return payload;
    if (payload.ok !== true || typeof payload.asOf !== "string" || typeof payload.cached !== "boolean" ||
        !Array.isArray(payload.buses) || !Array.isArray(payload.arrivals14)) {
      return { ok: false, reason: "응답 형식이 올바르지 않습니다" };
    }
    const validBuses = payload.buses.every(bus => bus && typeof bus.plate === "string" &&
      Number.isFinite(bus.lat) && Number.isFinite(bus.lng) && bus.lastStnId != null &&
      Number.isFinite(bus.sectOrd) && Number.isFinite(bus.stopFlag) && typeof bus.dataTm === "string");
    const arrivalsOk = list => list.every(item => item && typeof item.plate === "string" && Number.isFinite(item.seconds));
    // arrivals16은 나중에 생긴 필드라 예전 창구 응답에는 없을 수 있습니다. 없으면 빈 배열로 봅니다.
    const arrivals16 = payload.arrivals16 === undefined ? [] : payload.arrivals16;
    if (!Array.isArray(arrivals16)) return { ok: false, reason: "응답 형식이 올바르지 않습니다" };
    if (!validBuses || !arrivalsOk(payload.arrivals14) || !arrivalsOk(arrivals16)) return { ok: false, reason: "버스 자료 형식이 올바르지 않습니다" };
    return { ok: true, asOf: payload.asOf, cached: payload.cached, buses: payload.buses, arrivals14: payload.arrivals14, arrivals16: arrivals16 };
  }

  const STATE_LABELS = { ok: "탈 수 있어요", hurry: "서둘러요", dim: "탈 수 없어요" };

  // 남은 시간으로 상태를 정합니다. 파랑과 빨강 모두 같은 기준입니다(사용자 결정 2026-12-22):
  // 3분 이하 "탈 수 없어요", 3분 초과 10분 미만 "서둘러요", 10분 이상 "탈 수 있어요".
  function rowState(minutes, stop, config) {
    const limits = (config && config.stateMin) || { no: 3, ok: 10 };
    // 남은 시간이 숫자가 아니면 탈 수 있다고 말하지 않습니다.
    if (typeof minutes !== "number" || !Number.isFinite(minutes)) return "dim";
    // 화면에 보이는 분(반올림)과 상태가 어긋나지 않도록 반올림한 값으로 판단합니다.
    minutes = Math.round(minutes);
    if (minutes <= limits.no) return "dim";
    if (minutes < limits.ok) return "hurry";
    return "ok";
  }

  // 경로를 따라 지정한 간격으로 진행 방향 화살표의 좌표와 방위를 계산합니다.
  function arrowPoints(path, spacingMeters, offsetMeters) {
    if (!Array.isArray(path) || path.length < 2 || spacingMeters <= 0) return [];
    const segments = [];
    let total = 0;
    for (let index = 0; index < path.length - 1; index += 1) {
      const first = path[index];
      const second = path[index + 1];
      const middleLat = (first[0] + second[0]) / 2;
      const north = (second[0] - first[0]) * 111320;
      const east = (second[1] - first[1]) * 111320 * Math.cos(middleLat * Math.PI / 180);
      const length = Math.hypot(north, east);
      if (length === 0) continue;
      const bearing = (Math.atan2(east, north) * 180 / Math.PI + 360) % 360;
      segments.push({ first, second, start: total, length, bearing });
      total += length;
    }
    if (total === 0) return [];
    const points = [];
    for (let distance = Math.max(0, offsetMeters); distance <= total + 1e-7; distance += spacingMeters) {
      const segment = segments.find(item => distance <= item.start + item.length + 1e-7);
      if (!segment) break;
      const fraction = Math.max(0, Math.min(1, (distance - segment.start) / segment.length));
      points.push({
        lat: segment.first[0] + (segment.second[0] - segment.first[0]) * fraction,
        lng: segment.first[1] + (segment.second[1] - segment.first[1]) * fraction,
        bearing: segment.bearing
      });
    }
    return points;
  }

  // 지도의 확대 수준과 위도에서 한 픽셀에 해당하는 지상 거리를 계산합니다.
  function metersPerPixel(lat, zoom) {
    return 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, zoom);
  }

  // 경로의 각 점을 진행 방향의 오른쪽으로 옮긴 새 좌표 배열을 만듭니다.
  function offsetPath(path, meters) {
    if (!Array.isArray(path) || path.length < 2) return Array.isArray(path) ? path.map(point => point.slice()) : [];
    function vector(from, to, atLat) {
      const east = (to[1] - from[1]) * 111320 * Math.cos(atLat * Math.PI / 180);
      const north = (to[0] - from[0]) * 111320;
      const length = Math.hypot(east, north);
      return length === 0 ? null : { east: east / length, north: north / length };
    }
    return path.map(function (point, index) {
      let before = null;
      let after = null;
      for (let i = index - 1; i >= 0 && !before; i -= 1) before = vector(path[i], point, point[0]);
      for (let i = index + 1; i < path.length && !after; i += 1) after = vector(point, path[i], point[0]);
      if (!before && !after) return point.slice();
      let eastDirection = (before ? before.east : 0) + (after ? after.east : 0);
      let northDirection = (before ? before.north : 0) + (after ? after.north : 0);
      let magnitude = Math.hypot(eastDirection, northDirection);
      if (magnitude < 1e-12) {
        const direction = after || before;
        eastDirection = direction.east;
        northDirection = direction.north;
        magnitude = 1;
      }
      eastDirection /= magnitude;
      northDirection /= magnitude;
      const eastOffset = northDirection * meters;
      const northOffset = -eastDirection * meters;
      const cosLat = Math.cos(point[0] * Math.PI / 180);
      return [point[0] + northOffset / 111320, point[1] + eastOffset / (111320 * cosLat)];
    });
  }

  // 버스를 각 노선도 정류소 줄에 놓고 표시용 상태를 계산합니다.
  function diagramRows(buses, data) {
    function rowFor(bus) {
      const color = classify(bus.plate, data.vehicles);
      const seq = locate(bus, data.stations);
      const arrival = estimate(bus, data);
      const state = arrival.minutes == null ? null : rowState(arrival.minutes, arrival.stop, data.config);
      const entering = color === "red" && seq === 13;
      return { bus, color, seq, estimate: arrival, state, entering, note: entering ? "단지 진입" : arrival.note || "" };
    }
    function rowsFor(stationList) {
      return stationList.map(station => ({
        seq: station.seq,
        station: station,
        buses: buses.map(rowFor).filter(row => row.seq === station.seq)
      }));
    }
    return {
      up: rowsFor(data.stations.filter(station => station.seq >= 1 && station.seq <= 13)),
      blue: rowsFor(data.stations.filter(station => station.seq >= 14 && station.seq <= 17)),
      red: data.redLoop.stops.map(stop => ({ stop: stop, buses: [] }))
    };
  }

  const api = { STATE_LABELS, STALE_SECONDS, positionAge, isFresh, classify, locate, estimate, estimates, advise, normalize, rowState, arrowPoints, metersPerPixel, offsetPath, diagramRows };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BusLogic = api;
})(typeof window !== "undefined" ? window : globalThis);
