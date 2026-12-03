import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { modelsToConfig } from "../src/model-config.js"
import type { ModelInfo } from "../src/models.js"
import { modelsToCatalogModelMap, shortVariantAliases } from "../src/opencode2/catalog.js"
import {
  CURSOR_UNPRICED_MODEL_IDS,
  getCursorModelCost,
  toOpenCode2Costs,
} from "../src/pricing.js"
import { CURSOR_UNPRICED_MODEL_REASONS } from "../src/pricing-data.js"

/**
 * Recorded AvailableModels catalog (this account, 2026-11-19). The provider
 * publishes one OpenCode entry per context tier and, where Cursor publishes a
 * distinct Fast mode, per speed. Effort and thinking variants stay on that
 * entry and share its rate. GPT-5 entries stay in this catalog. Their prices
 * are the retained last-known rates when the current docs omit them. Tests
 * must not fetch Cursor.
 */
const catalog = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures/selectable-catalog.json"), "utf8"),
) as ModelInfo[]

describe("selectable catalog pricing", () => {
  const config = modelsToConfig(catalog)
  const catalog2 = modelsToCatalogModelMap(catalog)

  it("prices every selectable entry", () => {
    expect(CURSOR_UNPRICED_MODEL_IDS).toEqual(["default"])
    expect(CURSOR_UNPRICED_MODEL_REASONS).toHaveProperty("default")
    expect(Object.keys(config).sort()).toEqual(Object.keys(catalog2).sort())
    const uncovered: string[] = []
    for (const id of Object.keys(config)) {
      const cost = getCursorModelCost(id)
      if (id === "default") {
        expect(cost).toBeUndefined()
        expect(config[id].cost).toBeUndefined()
        expect(catalog2[id]?.cost).toEqual([])
        continue
      }
      if (!cost) {
        uncovered.push(id)
        continue
      }
      expect(config[id].cost).toEqual(cost)
      expect(catalog2[id]?.cost).toEqual(toOpenCode2Costs(cost))
    }
    expect(uncovered).toEqual([])
  })

  it("publishes probed image input and flat rates on both hosts", () => {
    const models = [
      { id: "gemini-4-carbon", input: 4, output: 20, cacheRead: 0.2, hasLongEntry: true },
      { id: "gemini-4-hydrogen", input: 1.5, output: 7.5, cacheRead: 0.075, hasLongEntry: true },
      { id: "gemini-4-neon", input: 3, output: 15, cacheRead: 0.15, hasLongEntry: true },
      { id: "kimi-k3", input: 3, output: 15, cacheRead: 0.3, hasLongEntry: false },
    ]
    for (const { id, input, output, cacheRead, hasLongEntry } of models) {
      const entries = hasLongEntry ? [id, `${id}-1m`] : [id]
      for (const entry of entries) {
        expect(config[entry]).toMatchObject({
          attachment: true,
          modalities: { input: ["text", "image"], output: ["text"] },
        })
        expect(config[entry].cost).toEqual({ input, output, cache_read: cacheRead })
        expect(catalog2[entry]).toMatchObject({
          modelID: id,
          capabilities: { input: ["text", "image"], output: ["text"] },
          cost: [{ input, output, cache: { read: cacheRead, write: 0 } }],
        })
      }
    }
  })

  it("publishes GPT-6 base, Fast, and long-context rates with 1M limits on both hosts", () => {
    // Each GPT-6 model page publishes Fast at 2x and a >272k tier at 2x
    // input/cache and 1.5x output, so every one gets base, Fast, and both
    // 1M entries.
    const models = [
      { id: "gpt-6.2-sol", input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      { id: "gpt-6.1-sol", input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      { id: "gpt-6-sol", input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
      { id: "gpt-6.2-astra", input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
      { id: "gpt-6-astra", input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
      { id: "gpt-6.1-terra", input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
      { id: "gpt-6-luna", input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    ]
    for (const { id, input, output, cacheRead, cacheWrite } of models) {
      const tier = {
        tier: { type: "context", size: 272_000 },
        input: input * 2,
        output: output * 1.5,
        cache_read: cacheRead * 2,
        cache_write: cacheWrite * 2,
      }
      const fast = { input: input * 2, output: output * 2, cache_read: cacheRead * 2, cache_write: cacheWrite * 2 }
      expect(config[id].cost).toEqual({ input, output, cache_read: cacheRead, cache_write: cacheWrite, tiers: [tier] })
      expect(config[id + "-fast"].cost).toEqual({
        ...fast,
        tiers: [{ ...tier, input: fast.input * 2, output: fast.output * 1.5, cache_read: fast.cache_read * 2, cache_write: fast.cache_write * 2 }],
      })
      expect(config[id + "-1m"].cost).toEqual(config[id].cost)
      expect(config[id + "-1m-fast"].cost).toEqual(config[id + "-fast"].cost)
      for (const entry of [id, id + "-fast"]) {
        expect(config[entry]).toMatchObject({
          attachment: true,
          reasoning: true,
          modalities: { input: ["text", "image"], output: ["text"] },
          limit: { context: 272_000 },
        })
      }
      for (const entry of [id + "-1m", id + "-1m-fast"]) {
        expect(config[entry].limit.context).toBe(1_000_000)
        expect(config[entry].attachment).toBe(true)
      }
      expect(catalog2[id]).toMatchObject({
        modelID: id,
        capabilities: { input: ["text", "image"], output: ["text"] },
        cost: [
          { input, output, cache: { read: cacheRead, write: cacheWrite } },
          { tier: { type: "context", size: 272_000 }, input: input * 2, output: output * 1.5, cache: { read: cacheRead * 2, write: cacheWrite * 2 } },
        ],
        limit: { context: 272_000 },
      })
      expect(catalog2[id + "-1m"]?.limit.context).toBe(1_000_000)
      const aliases = shortVariantAliases(catalog2[id]!.variants, 272_000)
      for (const alias of ["low", "medium", "high", "xhigh", "max"]) {
        expect(aliases.has(alias)).toBe(true)
      }
    }
    // Sol and Terra also offer a no-thinking effort; the Astra rows start at low.
    expect(shortVariantAliases(catalog2["gpt-6-sol"]!.variants, 272_000).has("none")).toBe(true)
    expect(shortVariantAliases(catalog2["gpt-6.2-sol"]!.variants, 272_000).has("none")).toBe(false)
  })
  it("keeps effort and thinking variants on the entry price, and splits Fast", () => {
    expect(Object.keys(config["gpt-5.4"].variants).length).toBeGreaterThan(1)
    expect(Object.values(config["gpt-5.4"].variants).every((variant) =>
      !(variant as { cursorVariantParameters?: { id: string; value: string }[] }).cursorVariantParameters
        ?.some((parameter) => parameter.id === "fast" && parameter.value === "true"),
    )).toBe(true)
    expect(Object.keys(config["gpt-5.4-fast"].variants).length).toBeGreaterThan(1)
    expect(config["gpt-5.4-1m"].cost).toEqual(getCursorModelCost("gpt-5.4"))
    // This account's GPT-5.4 and GPT-5.5 catalogs offer Fast only at 272k.
    expect(config["gpt-5.4-1m-fast"]).toBeUndefined()
    expect(config["gpt-5.5-1m-fast"]).toBeUndefined()
    expect(config["claude-fable-5-2-fast"].cost).toEqual({
      input: 16, output: 80, cache_read: 0.4, cache_write: 20,
    })
    expect(config["claude-fable-5-2-1m-fast"].cost).toEqual(config["claude-fable-5-2-fast"].cost)
    expect(config["gpt-5.2-fast"].cost).toEqual({ input: 3.5, output: 28, cache_read: 0.35 })
    expect(config["gpt-5.3-codex-fast"].cost).toEqual({ input: 3.5, output: 28, cache_read: 0.35 })
    const keepsFastOff = (id: string) => Object.values(config[id].variants).every((variant) =>
      !(variant as { cursorVariantParameters?: { id: string; value: string }[] }).cursorVariantParameters
        ?.some((parameter) => parameter.id === "fast" && parameter.value === "true"),
    )
    expect(keepsFastOff("claude-fable-5-2")).toBe(true)
    expect(keepsFastOff("gpt-5.2")).toBe(true)
    expect(keepsFastOff("gpt-5.3-codex")).toBe(true)
    expect(config["gpt-5.6-sol-1m-fast"].cost).toEqual(getCursorModelCost("gpt-5.6-sol-fast"))
    expect(catalog2["gpt-5.6-sol-1m"]?.cost?.[1]?.tier).toEqual({ type: "context", size: 272_000 })
    expect(catalog2["gpt-5.6-sol-1m"]?.cost?.[1]?.input).toBe(8)
    expect(catalog2["gpt-5.6-sol-1m"]?.cost?.[1]?.output).toBe(30)
    expect(catalog2["gpt-5.6-sol-1m"]?.cost?.[1]?.cache).toEqual({ read: 0.8, write: 10 })
    expect(catalog2["gpt-5.6-sol-1m-fast"]?.cost?.[1]?.input).toBe(16)
    expect(catalog2["gpt-5.6-sol-1m-fast"]?.cost?.[1]?.output).toBe(60)
    expect(catalog2["gpt-5.6-sol-1m-fast"]?.cost?.[1]?.cache).toEqual({ read: 1.6, write: 20 })
    expect(config["claude-haiku-5-5"].cost?.tiers?.[0]?.tier.size).toBe(100_000)
    expect(config["grok-4.7-500k"].cost?.tiers?.[0]?.tier.size).toBe(256_000)
    expect(config["grok-4.7-500k-fast"].cost?.tiers?.[0]?.input).toBe(6)
    expect(config["gpt-5.5-fast"].cost).toEqual({ input: 12.5, output: 75, cache_read: 1.25 })
    expect(config["claude-opus-5-fast"].cost).toEqual({
      input: 10,
      output: 50,
      cache_read: 1,
      cache_write: 12.5,
    })
    expect(config["claude-opus-5-5-1m-fast"].cost).toEqual({
      input: 8,
      output: 40,
      cache_read: 0.4,
      cache_write: 10,
    })
  })
})
