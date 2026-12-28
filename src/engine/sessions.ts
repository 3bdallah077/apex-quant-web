export type MarketSession = {
  id: "SYDNEY" | "TOKYO" | "LONDON" | "NEW_YORK";
  labelAr: string;
  labelEn: string;
  timezone: string;
  open: boolean;
  localTime: string;
  windowLocal: string;
};

export type SessionSnapshot = {
  utcIso: string;
  fxWeekendClosed: boolean;
  overlapLondonNy: boolean;
  cryptoContinuous: true;
  holidayCalendarStatus: "UNKNOWN_HOLIDAY_CALENDAR";
  sessions: MarketSession[];
};

const DEFINITIONS: Array<{
  id: MarketSession["id"];
  labelAr: string;
  labelEn: string;
  timezone: string;
  openMin: number;
  closeMin: number;
  windowLocal: string;
}> = [
  {
    id: "SYDNEY",
    labelAr: "سيدني",
    labelEn: "Sydney",
    timezone: "Australia/Sydney",
    openMin: 7 * 60,
    closeMin: 16 * 60,
    windowLocal: "07:00–16:00",
  },
  {
    id: "TOKYO",
    labelAr: "طوكيو",
    labelEn: "Tokyo",
    timezone: "Asia/Tokyo",
    openMin: 9 * 60,
    closeMin: 15 * 60,
    windowLocal: "09:00–15:00",
  },
  {
    id: "LONDON",
    labelAr: "لندن",
    labelEn: "London",
    timezone: "Europe/London",
    openMin: 8 * 60,
    closeMin: 16 * 60 + 30,
    windowLocal: "08:00–16:30",
  },
  {
    id: "NEW_YORK",
    labelAr: "نيويورك",
    labelEn: "New York",
    timezone: "America/New_York",
    openMin: 8 * 60,
    closeMin: 17 * 60,
    windowLocal: "08:00–17:00",
  },
];

function localClock(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekday = get("weekday");
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return {
    weekday,
    minutes: hour * 60 + minute,
    formatted: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    isWeekend: weekday === "Sat" || weekday === "Sun",
  };
}

/**
 * Computes DST-aware global trading session clocks from a UTC timestamp.
 * Explicitly flags holiday calendars as UNKNOWN rather than assuming open exchanges.
 */
export function getMarketSessions(nowMs = Date.now()): SessionSnapshot {
  const date = new Date(nowMs);
  const utcDay = date.getUTCDay(); // 0=Sun .. 6=Sat
  const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  const fxWeekendClosed =
    utcDay === 6 ||
    (utcDay === 5 && utcMinutes >= 22 * 60) ||
    (utcDay === 0 && utcMinutes < 22 * 60);

  const sessions: MarketSession[] = DEFINITIONS.map((def) => {
    const clk = localClock(date, def.timezone);
    const open =
      !clk.isWeekend && clk.minutes >= def.openMin && clk.minutes < def.closeMin;
    return {
      id: def.id,
      labelAr: def.labelAr,
      labelEn: def.labelEn,
      timezone: def.timezone,
      open,
      localTime: clk.formatted,
      windowLocal: def.windowLocal,
    };
  });

  const london = sessions.find((s) => s.id === "LONDON")!.open;
  const ny = sessions.find((s) => s.id === "NEW_YORK")!.open;

  return {
    utcIso: date.toISOString(),
    fxWeekendClosed,
    overlapLondonNy: london && ny,
    cryptoContinuous: true,
    holidayCalendarStatus: "UNKNOWN_HOLIDAY_CALENDAR",
    sessions,
  };
}
