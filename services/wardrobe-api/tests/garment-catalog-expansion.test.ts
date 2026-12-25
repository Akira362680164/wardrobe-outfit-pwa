import {describe,expect,it} from "vitest";
import {COLOR_ALIAS_MAP,COLOR_HUE_GROUPS,COLOR_OPTIONS,getColorHueFamily,normalizeSubcategoryForCategory} from "@wardrobe/domain-catalog";
import {WISHLIST_FIELDS_INHERITED_FROM_GARMENT} from "../src/workspace/wishlist-inheritance.js";
import {normalizeGarmentPayload} from "../src/workspace/payload-normalizer.js";
import {projectGarment,UI_READ_ARGS} from "../src/agent/ui-read.js";
import {UI_WRITE_ARGS} from "../src/agent/ui-write.js";
const base={id:"00000000-0000-4000-8000-000000000001",revision:1,createdAt:"2026-12-24T00:00:00Z",updatedAt:"2026-12-24T00:00:00Z"};
const payload={name:"Synthetic garment",category:"tops",subcategory:"hardshell",colors:{mode:"main_with_accent",primary:"墨绿",accents:["雾蓝"]},seasons:[],styles:[],productColorName:" Synthetic Arctic ",productColorCode:"QA-01"};
describe("expanded wardrobe catalog",()=>{
 it("retains legacy palette and assigns each new and legacy standard shade to exactly one hue",()=>{
  expect(COLOR_OPTIONS.slice(0,26)).toEqual(["黑","白","灰","米白","米","卡其","棕","蓝","牛仔蓝","绿","红","粉","深灰","杏","驼","咖啡","酒红","橙","黄","天蓝","藏青","橄榄绿","墨绿","紫","金","银"]);
  const colors=COLOR_HUE_GROUPS.flatMap(g=>[...g.colors]);
  expect(new Set(colors).size).toBe(COLOR_OPTIONS.length);
  expect(new Set(colors)).toEqual(new Set(COLOR_OPTIONS));
  expect(getColorHueFamily("雾蓝")).toBe("blue");
  expect(normalizeSubcategoryForCategory("tops","hardshell")).toBe("hardshell");
  expect(normalizeSubcategoryForCategory("shoes","hardshell")).toBeUndefined();
 });
 it("validates optional official shade attributes, keeps source values and strips malformed historical ones",()=>{
  const normalized=normalizeGarmentPayload(payload);
  expect(projectGarment({...base,payload:normalized},["wardrobe:read"])).toMatchObject({subcategory:"hardshell",colors:payload.colors,productColorName:"Synthetic Arctic",productColorCode:"QA-01"});
  expect(normalizeGarmentPayload({...payload,productColorName:4,productColorCode:"x".repeat(81)})).not.toHaveProperty("productColorCode");
  expect(UI_WRITE_ARGS.updateGarment.safeParse({id:base.id,expectedRevision:1,clientMutationId:"catalog",patch:{productColorCode:null}}).success).toBe(true);
  expect(UI_READ_ARGS.listGarments.safeParse({filter:{subcategory:"hardshell",colorFamily:"blue"}}).success).toBe(true);
  expect(UI_READ_ARGS.listGarments.safeParse({filter:{colorFamily:"arbitrary"}}).success).toBe(false);
 });
 it("keeps canonical shade aliases conflict-free and inherits official color metadata on wishlist undo",()=>{
  expect(COLOR_ALIAS_MAP).not.toHaveProperty("浅灰");
  expect(COLOR_ALIAS_MAP).not.toHaveProperty("宝蓝");
  expect(WISHLIST_FIELDS_INHERITED_FROM_GARMENT).toContain("productColorName");
  expect(WISHLIST_FIELDS_INHERITED_FROM_GARMENT).toContain("productColorCode");
 });
});
