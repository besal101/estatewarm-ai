import { describe, expect, it } from "vitest";
import { provRow } from "./prov.js";
import { scanApproved } from "./prov-scan.js";

const row = ["test-1","Approved","Residential Sale","Apartment","Studio","Example Hills","Dubai",
  1010000.25,"",425.3,"","","",false,"Example Tower"];
describe("PROV snapshot", () => {
  it("defaults blank currencies to AED, keeps exact fils and parses studios", () => {
    expect(provRow(row)).toMatchObject({amount:101000025,bedrooms:0,defaulted:true,purpose:"SALE",area:425});
    expect(provRow([...row.slice(0,8),"AED",...row.slice(9)])?.defaulted).toBe(false);
  });
  it.each([[1,"Archived"],[1,"Pending Approval"],[5,""],[7,0],[7,Infinity],[8,"USD"],[13,true]] as const)(
    "skips invalid field %i with value %s", (field,value) => {
      const copy = [...row]; copy[field] = value;
      expect(provRow(copy)).toBeUndefined();
    });
  it("only compares rentals with a yearly asking price", () => {
    const rent = [...row]; rent[2] = "Commercial Rent"; rent[10] = "Monthly";
    expect(provRow(rent)).toBeUndefined();
    rent[10] = "Yearly";
    expect(provRow(rent)).toMatchObject({purpose:"RENT",commercial:true});
  });
  const page = (offset:number) => ({meta:{offset,total:101},
    data:Array.from({length:offset ? 1:100},(_,i) => ({referenceNo:"test-" + (offset+i),
      propertyStatusName:"Approved",owner:"PRIVATE",phone:"PRIVATE",price:100}))});
  it("reconciles pages without retaining contact fields", async () => {
    const scan = await scanApproved(async (offset) => page(offset));
    expect(scan.rows).toHaveLength(101);
    expect(JSON.stringify(scan)).not.toContain("PRIVATE");
  });
  it("aborts on a repeated page, duplicate reference, changing count or truncated response", async () => {
    await expect(scanApproved(async () => page(0))).rejects.toThrow("Incomplete");
    await expect(scanApproved(async (offset) => offset ? {...page(offset),data:page(0).data.slice(0,1)} : page(0))).rejects.toThrow("Invalid");
    await expect(scanApproved(async (offset) => ({...page(offset),meta:{offset,total:offset ? 102:101}}))).rejects.toThrow("Incomplete");
    await expect(scanApproved(async () => ({...page(0),data:[]}))).rejects.toThrow("Incomplete");
  });
});
