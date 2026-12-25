import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureImageUrls, imageCacheKey, repairEntityImageRefs, repairAuthenticatedReadResponse } from './ensure-image-urls-reference.mjs';
const id = '12345678-1111-4111-8111-111111111111';
const other = '12345678-2222-4222-8222-222222222222';
const asset = '12345678-3333-4333-8333-333333333333';
const img = Object.freeze({assetId:asset,isPrimary:true,expiresAt:'existing'});
const expected=(res,eid,v)=>`./wardrobe-assets/${res}/${eid}/${asset}/${v}`;
const e=Object.freeze({id,revision:7,images:[img],name:'synthetic',measurements:{test:'preserved'}});
test('all missing path fields derive exact resource/entity/asset/variant and preserve original DTO',()=>{
  const out=repairEntityImageRefs(e,'garments');
  assert.deepEqual(out,{...e,images:[{...img,thumbUrl:expected('garments',id,'thumbnail'),originalUrl:expected('garments',id,'original')}]});
  assert.equal(e.images[0].thumbUrl,undefined);
  assert.equal(out.measurements,e.measurements);
  assert.equal(imageCacheKey('garments',id,asset,'thumbnail'),`garments/${id}/${asset}/thumbnail`);
  assert.notEqual(imageCacheKey('outfits',id,asset,'thumbnail'),imageCacheKey('garments',id,asset,'thumbnail'));
});
test('keep a legitimate existing current tuple path, including explicit alternate variant',()=>{
  const url=expected('garments',id,'original').replace('./','/private/space/');
  const fixed=ensureImageUrls({...img,thumbUrl:url},'garments',id,'/private/space/');
  assert.equal(fixed.thumbUrl,url);assert.equal(fixed.originalUrl,expected('garments',id,'original'));
  const again=ensureImageUrls(fixed,'garments',id,'/private/space/');
  assert.deepEqual(again,fixed);
});
test('external/credential/mismatched/deceptive paths are suppressed, malformed UUIDs stay placeholder',()=>{
  for(const bad of ['https://example.invalid/foo.png','//example.invalid/foo.png','data:image/svg+xml,evil','javascript:evil',expected('garments',other,'thumbnail'),expected('garments',id,'thumbnail')+'?token=FAKE',expected('outfits',id,'thumbnail'),'./wardrobe-assets/../x','./wardrobe-assets/%2f']) {
    assert.equal(ensureImageUrls({...img,thumbUrl:bad},'garments',id).thumbUrl,'');
  }
  for(const invalid of ['../unsafe','123',null,undefined,{}]){
    assert.equal(ensureImageUrls({...img,assetId:invalid},'garments',id).thumbUrl,'');
    assert.equal(ensureImageUrls(img,'garments',invalid).originalUrl,'');
  }
  assert.equal(imageCacheKey('garments',id,asset,'svg'),null);
});
test('list/detail and variants of DTOs preserve their own entity binding and sync metadata',()=>{
  for(const [list,detail,resource] of [['listGarments','getGarment','garments'],['listOutfits','getOutfit','outfits'],['listWishlist','getWishlistItem','wishlist']]){
    const entity=resource==='outfits'?{id,revision:3,coverImage:img}:e;
    const response={data:{items:[entity],nextCursor:'a',syncVersion:43}};
    const a=repairAuthenticatedReadResponse(list,response,{imagesAuthorized:true});
    assert.equal(a.data.syncVersion,43);assert.equal(a.data.nextCursor,'a');
    const b=repairAuthenticatedReadResponse(detail,{data:entity},{imagesAuthorized:true});
    const ref=resource==='outfits'?b.data.coverImage:b.data.images[0];
    assert.equal(ref.thumbUrl,expected(resource,id,'thumbnail'));
    assert.deepEqual(a.data.items[0],b.data);
  }
});
test('nested explicit garment uses own id, no inferred push identity, original weather/revision kept',()=>{
  const plan={id:other,outfitId:other,revision:6,itemIds:[id],garments:[e],items:[{id:other,garment:e}]};
  const today={weather:{city:'synthetic'},primary:plan,backups:[plan],worn:plan,latestPush:{id:other,collageImage:img,outfitId:other},syncVersion:2};
  const result=repairAuthenticatedReadResponse('getToday',{data:today},{imagesAuthorized:true}).data;
  for(const p of [result.primary,result.backups[0],result.worn]){
    assert.equal(p.garments[0].images[0].thumbUrl,expected('garments',id,'thumbnail'));
    assert.equal(p.items[0].garment.images[0].thumbUrl,expected('garments',id,'thumbnail'));
    assert.equal(p.revision,6);
  }
  assert.equal(result.latestPush.collageImage.thumbUrl,'');
  const withBinding=repairAuthenticatedReadResponse('getToday',{data:today},{imagesAuthorized:true,getVerifiedPushCoverBinding:()=>({resource:'outfits',entityId:other})});
  assert.equal(withBinding.data.latestPush.collageImage.thumbUrl,expected('outfits',other,'thumbnail'));
  assert.equal(result.weather,today.weather);assert.equal(result.syncVersion,2);
});
test('error responses including HTTP-200 business errors, unauthorized calls and writes are not changed',()=>{
  for(const response of [{error:{code:'not_connected'}},{error:{code:'not_found'},data:{items:[e]}}]){
    assert.strictEqual(repairAuthenticatedReadResponse('listGarments',response,{imagesAuthorized:true}),response);
  }
  const noScope={data:{items:[e]}};
  assert.strictEqual(repairAuthenticatedReadResponse('listGarments',noScope),noScope);
  const write={data:e};
  assert.strictEqual(repairAuthenticatedReadResponse('updateGarment',write,{imagesAuthorized:true}),write);
});
