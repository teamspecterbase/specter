import { parse } from "yaml";

export type YamlValue = string | number | boolean | null | YamlValue[] | YamlMap;
export interface YamlMap {
  [key: string]: YamlValue;
}

/** A settings file. Anything that is not a list of settings (an empty file) reads as no settings. */
export function parseYaml(source: string): YamlMap {
  const value = parse(source) as unknown;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as YamlMap) : {};
}
