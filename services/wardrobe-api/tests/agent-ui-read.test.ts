import { describe, expect, it } from "vitest";
import type { WorkspaceEntity } from "@wardrobe/cloud-contracts";
import { projectGarment, projectOutfit, projectPacking, projectPlan, projectWishlist, visibleUiAsset, resolveUiGarmentIds } from "../src/agent/ui-read.js";

const dressId="00000000-0000-4000-8000-000000000001";
const otherId="00000000-0000-4000-8000-000000000002";
const main="00000000-0000-4000-8000-000000000003";
const ref="00000000-0000-4000-8000-000000000004";
const privateAsset="00000000-0000-4000-8000-000000000005";
const outfitId="00000000-0000-4000-8000-000000000006";
const date="2026-12-24T00:00:00.000Z";
const e=(id:string,payload:Record<string,unknown>):WorkspaceEntity=>({id,revision:1,createdAt:date,updatedAt:date,payload});
const garment=e(dressId,{legacyItemId:17,name:"synthetic",category:"tops",colors:{mode:"single",primary:"粉色"},
  referenceOutfitImages:[{id:"ref1", assetField:"referenceOutfitImage:ref1"},{id:"evil",assetField:"profileImageDataUrl"}],
  internalToken:"must-not-leak",primaryImageAssetId:ref});
for(const [field,assetId] of [["imageDataUrl",main],["referenceOutfitImage:ref1",ref],["profileImageDataUrl",privateAsset]]) {
  garment.assetRefs??={};
  garment.assetRefs[field]={assetId,variants:field==="imageDataUrl"?["original"]:["thumbnail"],sha256:"a".repeat(64),mimeType:"image/webp"};
}
const outfit=e(outfitId,{name:"sample",source:"ai",itemIds:[17,18,otherId]});
describe("personal agent UI projections",()=>{
  it("projects only known user-visible fields and scoped image references",()=>{
    const result=projectGarment(garment,["wardrobe:read","images:read"]);
    expect(result).not.toHaveProperty("internalToken");
    expect(result.images).toEqual(expect.arrayContaining([
      expect.objectContaining({assetId:main,thumbUrl:expect.stringMatching(/\/original$/),isPrimary:false}),
      expect.objectContaining({assetId:ref,originalUrl:expect.stringMatching(/\/thumbnail$/),isPrimary:true})
    ]));
    expect(result.images).toHaveLength(2);
    expect(projectGarment(garment,["wardrobe:read"]).images).toEqual([]);
    expect(visibleUiAsset("garments",garment,privateAsset)).toBe(false);
    expect(visibleUiAsset("profiles",garment,main)).toBe(false);
  });
  it("maps owned legacy IDs and filters unknown relationship IDs",()=>{
    expect(projectOutfit(outfit,[],[garment])).toMatchObject({source:"ai_generated",itemIds:[dressId]});
    expect(resolveUiGarmentIds([17], [garment,e(otherId,{legacyItemId:17})])).toEqual([]);
    expect(projectPlan(e(otherId,{outfitId,status:"planned",isPrimary:true,date:"2026-12-24"}),{garments:[garment],outfits:[outfit]})).toMatchObject({id:otherId,role:"primary",status:"planned",itemIds:[dressId]});
    expect(projectPlan(e(otherId,{worn:true,date:"2026-12-24",outfitId}),{garments:[garment],outfits:[outfit]})).toMatchObject({status:"worn"});
    expect(projectPacking(e(otherId,{locationSummary:"实际目的地",destination:"旧位置",packingChecklist:[]}),[]).locationSummary).toBe("实际目的地");
    expect(projectPacking(e(otherId,{destination:"兼容位置",packingChecklist:[]}),[]).locationSummary).toBe("兼容位置");
    expect(projectPacking(e(otherId,{packingChecklist:[{id:"p1",itemId:17,label:"sample",checked:true},{id:"p2",garmentId:otherId,label:"missing"}]}),[garment]).items).toEqual([
      expect.objectContaining({id:"p1",garmentId:dressId,checked:true}),
      expect.objectContaining({id:"p2",garmentId:undefined,checked:false}),
    ]);
    expect(projectWishlist(e(otherId,{purchased:true,status:"interested",convertedGarmentId:dressId}),[],[garment])).toMatchObject({status:"purchased",convertedGarmentId:dressId});
  });
});

describe("mobile image binding compatibility", () => {
  const mobileRef = "00000000-0000-4000-8000-000000000007";
  const unlisted = "00000000-0000-4000-8000-000000000008";
  const photo = (assetId: string) => ({assetId, variants:["original"] as Array<"original"|"thumbnail">, sha256:"a".repeat(64), mimeType:"image/png"});
  it("exposes dot-separated fieldName garment and outfit bindings; hides unlisted refs", () => {
    const g = e(dressId, {referenceOutfitImages:[{id:"r-mobile",fieldName:"referenceOutfitImage.r-mobile"}]});
    g.assetRefs = {imageDataUrl:photo(main), "referenceOutfitImage.r-mobile":photo(mobileRef), "referenceOutfitImage.hidden":photo(unlisted)};
    expect(projectGarment(g,["images:read"]).images.map(i=>i.assetId)).toEqual([main,mobileRef]);
    expect(visibleUiAsset("garments",g,mobileRef)).toBe(true);
    expect(visibleUiAsset("garments",g,unlisted)).toBe(false);
    const o = e(outfitId, {outfitRealImages:[{id:"r-mobile",fieldName:"outfitRealImage.r-mobile"}]});
    o.assetRefs={"outfitRealImage.r-mobile":photo(mobileRef),"outfitRealImage.hidden":photo(unlisted)};
    expect(projectOutfit(o,["images:read"],[]).coverImage?.assetId).toBe(mobileRef);
    expect(visibleUiAsset("outfits",o,mobileRef)).toBe(true);
    expect(visibleUiAsset("outfits",o,unlisted)).toBe(false);
  });
});

describe("image variant authorization", () => {
  it("only permits variants explicitly exposed by visible bindings", () => {
    expect(visibleUiAsset("garments",garment,main,"original")).toBe(true);
    expect(visibleUiAsset("garments",garment,main,"thumbnail")).toBe(false);
    expect(visibleUiAsset("garments",garment,ref,"thumbnail")).toBe(true);
    expect(visibleUiAsset("garments",garment,ref,"original")).toBe(false);
    expect(visibleUiAsset("garments",garment,privateAsset,"thumbnail")).toBe(false);
    const both = e(dressId, {referenceOutfitImages:[{id:"x",fieldName:"referenceOutfitImage.x"}]});
    both.assetRefs = {imageDataUrl:{...garment.assetRefs!.imageDataUrl}, "referenceOutfitImage.x":{...garment.assetRefs!["referenceOutfitImage:ref1"],assetId:main}};
    expect(visibleUiAsset("garments",both,main,"thumbnail")).toBe(true);
    expect(visibleUiAsset("garments",both,main,"original")).toBe(true);
    expect(projectGarment(both,["images:read"]).images).toEqual([
      expect.objectContaining({assetId:main,thumbUrl:expect.stringMatching(/\/thumbnail$/),originalUrl:expect.stringMatching(/\/original$/),isPrimary:true}),
    ]);
  });
});
