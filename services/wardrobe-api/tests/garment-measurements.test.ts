import {describe,expect,it} from "vitest";
import {GarmentMeasurementsSchema} from "@wardrobe/cloud-contracts";
import {projectGarment} from "../src/agent/ui-read.js";
import {normalizeGarmentPayload,validateGarmentMeasurements} from "../src/workspace/payload-normalizer.js";
import {personalAgentMcpTools} from "../src/agent/routes.js";
const official={sizeLabel:"M",productCode:"SYNTHETIC-01",source:{kind:"official_garment_chart",url:"https://brand.example.invalid/product/01/measurements",checkedOn:"2026-12-24"},dimensionsCm:{garmentLength:72.5,chestCircumference:108,chestFlatWidth:54}};
const measured={source:{kind:"owner_measured",notes:"衣服平铺并用软尺测量"},dimensionsCm:{shoulderWidth:40,garmentLength:60.25}};
const payload={name:"Synthetic garment",category:"tops",colors:{mode:"single",primary:"绿"},seasons:[],styles:[]};
describe("optional verified finished-garment measurements",()=>{
 it("accepts exact bought size plus official garment data or owner's actual measured data; never invents missing fields",()=>{
  expect(GarmentMeasurementsSchema.parse(official)).toEqual(official);
  expect(GarmentMeasurementsSchema.parse(measured)).toEqual(measured);
  expect(normalizeGarmentPayload({...payload,measurements:official}).measurements).toEqual(official);
  expect(normalizeGarmentPayload(payload)).not.toHaveProperty("measurements");
  expect(normalizeGarmentPayload({...payload,measurements:null})).not.toHaveProperty("measurements");
 });
 it("rejects guessed/body tables, missing official source/purchased size, bad links, empty/unknown/implausible dimensions",()=>{
  const invalid=[
   {...official,sizeLabel:undefined},
   {...official,source:{kind:"official_garment_chart"}},
   {...official,source:{kind:"body_size_chart",url:"https://brand.example.invalid"}},
   {...official,source:{kind:"visual_inference"}},
   {...official,source:{kind:"official_garment_chart",url:"https://user:pass@brand.example.invalid/chart"}},
   {...official,source:{kind:"official_garment_chart",url:"https://brand.example.invalid/chart?token=sample"}},
   {...official,source:{kind:"official_garment_chart",url:"javascript:bad"}},
   {...official,dimensionsCm:{}},
   {...official,dimensionsCm:{chest:54}},
   {...official,dimensionsCm:{garmentLength:-20}},
   {...official,dimensionsCm:{garmentLength:250}},
   {...official,dimensionsCm:{garmentLength:"72"}},
   {...official,dimensionsCm:{shoeInsoleLength:100}},
   {...official,extras:{privateToken:"invalid"}},
  ];
  for(const value of invalid){
   expect(GarmentMeasurementsSchema.safeParse(value).success).toBe(false);
   expect(()=>validateGarmentMeasurements(value)).toThrow();
  }
 });
 it("projects only validated dimensions to the UI DTO, leaves absent/malformed legacy fields absent",()=>{
  const base={id:"00000000-0000-4000-8000-000000000001",revision:1,createdAt:"2026-12-24T00:00:00Z",updatedAt:"2026-12-24T00:00:00Z"};
  expect(projectGarment({...base,payload:{...payload,measurements:official}},["wardrobe:read"]).measurements).toEqual(official);
  expect(projectGarment({...base,payload},["wardrobe:read"])).not.toHaveProperty("measurements");
  expect(projectGarment({...base,payload:{...payload,measurements:{source:{kind:"guessed"},dimensionsCm:{garmentLength:72}}}},["wardrobe:read"])).not.toHaveProperty("measurements");
 });
 it("keeps existing native names and old args while exposing optional measurement schema to create/update",()=>{
  const full=personalAgentMcpTools(["wardrobe:read","wardrobe:write","images:read"]);
  expect(full).toHaveLength(42);
  const create=full.find(t=>t.name==="create_garment")!.inputSchema as any;
  const update=full.find(t=>t.name==="updateGarment")!.inputSchema as any;
  expect(create.properties.payload.properties.measurements.anyOf).toHaveLength(2);
  expect(create.properties.payload.additionalProperties).toBe(true);
  expect(update.properties.patch.properties.measurements.anyOf).toHaveLength(2);
  expect(update.properties.patch.required??[]).not.toContain("measurements");
  const read=personalAgentMcpTools(["wardrobe:read"]);
  expect(read.map(t=>t.name)).not.toContain("create_garment");
  expect(read.map(t=>t.name)).not.toContain("updateGarment");
 });
});
