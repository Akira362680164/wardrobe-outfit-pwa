import { z } from "zod";

// Finished-garment geometry only, in cm. Circumference and laid-flat widths
// have separate names; shoe inside/outside length is never suggested foot size.
const cm = (min: number, max: number) => z.number().finite().min(min).max(max).optional();
export const GarmentDimensionsCmSchema = z.object({
  garmentLength:cm(8,220), shoulderWidth:cm(8,100),
  chestCircumference:cm(20,260), chestFlatWidth:cm(10,130), sleeveLength:cm(1,130),
  waistCircumference:cm(20,260), waistFlatWidth:cm(10,130),
  hipCircumference:cm(20,260), hipFlatWidth:cm(10,130),
  pantsOutseam:cm(10,180), pantsInseam:cm(2,160), skirtLength:cm(8,180),
  shoeInsoleLength:cm(7,50), shoeOutsoleLength:cm(7,55), shoeWidth:cm(2,30),
  bootShaftHeight:cm(1,100), heelHeight:cm(0,25),
  bagWidth:cm(1,150), bagHeight:cm(1,150), bagDepth:cm(0.2,100), strapLength:cm(2,300),
  hatInnerCircumference:cm(15,110), accessoryLength:cm(.1,300), accessoryWidth:cm(.1,150),
}).strict().refine(values=>Object.values(values).some(value=>value!==undefined),{
  message:"Provide at least one actual finished-garment dimension in centimetres",
});

// A public product/chart reference is metadata only. The server never
// fetches it, and never accepts embedded credentials or signed access links.
const publicHttpsUrl=z.string().trim().max(2048).regex(/^https:\/\/[^\s]+$/i).refine(value=>{
  try {
    const url=new URL(value);
    return url.protocol==="https:" && url.hostname.includes(".") && !url.username && !url.password &&
      ![...url.searchParams.keys()].some(key=>/(?:token|signature|password|session|credential|api[_-]?key|authorization)/i.test(key));
  } catch { return false; }
},{message:"Use the public HTTPS official product or finished-garment size chart URL"});
const note=z.string().trim().min(1).max(500).optional();
const source=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("official_garment_chart"),url:publicHttpsUrl,checkedOn:z.string().date().optional(),notes:note}).strict(),
  z.object({kind:z.literal("owner_measured"),checkedOn:z.string().date().optional(),notes:note}).strict(),
]);
export const GarmentMeasurementsSchema=z.object({
  sizeLabel:z.string().trim().min(1).max(80).optional(), // actual bought/labeled size, not body size advice
  productCode:z.string().trim().min(1).max(160).optional(),
  source,
  dimensionsCm:GarmentDimensionsCmSchema,
}).strict().superRefine((value,ctx)=>{
  if(value.source.kind==="official_garment_chart"&&!value.sizeLabel)
    ctx.addIssue({code:z.ZodIssueCode.custom,path:["sizeLabel"],message:"An official chart requires the actually purchased size"});
});
export type GarmentMeasurements=z.infer<typeof GarmentMeasurementsSchema>;
