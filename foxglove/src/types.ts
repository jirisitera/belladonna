export interface Ranked {
  label: string;
  count: number;
}
export interface Country extends Ranked {
  code: string | null;
}
export interface Origin {
  lat: number;
  lon: number;
  count: number;
}
export interface Stats {
  since: string | null;
  totals: {
    connections: number;
    sources: number;
    countries: number;
    logins: number;
    shells: number;
    commands: number;
  };
  hours: number[];
  countries: Country[];
  origins: Origin[];
  networks: Ranked[];
  usernames: Ranked[];
  passwords: Ranked[];
  commands: Ranked[];
}
export type EventKind = "connect" | "failed" | "success" | "command" | "download";
export interface LiveEvent {
  id: number;
  kind: EventKind;
  code: string | null;
  country: string;
  lat: number | null;
  lon: number | null;
}
