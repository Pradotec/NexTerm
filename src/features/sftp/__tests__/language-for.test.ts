import { describe, expect, it } from "vitest";
import { languageFor } from "../fs";

// `languageFor` maps a filename to the Monaco language id the slim editor registers.
// Every expectation below must resolve to a grammar NexTerm actually ships (see
// src/features/editor/monaco.ts), so this guards against the file->language mapping
// drifting away from the registered set.
describe("languageFor", () => {
  it("maps common config extensions to their language id", () => {
    expect(languageFor("config.yaml")).toBe("yaml");
    expect(languageFor("config.yml")).toBe("yaml");
    expect(languageFor("package.json")).toBe("json");
    expect(languageFor("deploy.sh")).toBe("shell");
    expect(languageFor("script.bash")).toBe("shell");
    expect(languageFor("main.py")).toBe("python");
    expect(languageFor("schema.sql")).toBe("sql");
    expect(languageFor("app.conf")).toBe("ini");
    expect(languageFor("settings.ini")).toBe("ini");
    expect(languageFor("index.php")).toBe("php");
    expect(languageFor("notes.md")).toBe("markdown");
    expect(languageFor("data.xml")).toBe("xml");
    expect(languageFor("app.ts")).toBe("typescript");
    expect(languageFor("app.js")).toBe("javascript");
  });

  it("recognises special filenames", () => {
    expect(languageFor("Dockerfile")).toBe("dockerfile");
    expect(languageFor("Dockerfile.prod")).toBe("dockerfile");
    expect(languageFor("app.dockerfile")).toBe("dockerfile");
    expect(languageFor("nginx.conf")).toBe("nginx");
    expect(languageFor(".htaccess")).toBe("apache");
    expect(languageFor("apache2.conf")).toBe("apache");
    expect(languageFor("Makefile")).toBe("makefile");
  });

  it("falls back to plaintext for unknown extensions", () => {
    expect(languageFor("mystery.qwerty")).toBe("plaintext");
    expect(languageFor("README")).toBe("plaintext");
  });
});
