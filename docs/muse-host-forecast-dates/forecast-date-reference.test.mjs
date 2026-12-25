import assert from 'node:assert/strict';import {test} from 'node:test';
import {selectTodaySnapshot,mergeTodaySnapshots} from './forecast-date-reference.mjs';
const t={date:'2026-12-25',syncVersion:5,primary:{id:'synthetic-today'},forecastDays:[]};
const u={date:'2026-12-26',syncVersion:5,primary:{id:'synthetic-tomorrow'},forecast:{date:'2026-12-26',city:'Synthetic city',minC:0,maxC:4}};
test('explicit tomorrow is isolated from default today and legacy fallback',()=>{
  assert.equal(selectTodaySnapshot({authorityTodayDate:t.date,snapshots:{[t.date]:t,[u.date]:u}}).data,t);
  assert.equal(selectTodaySnapshot({requestedDate:u.date,authorityTodayDate:t.date,snapshots:{[t.date]:t,[u.date]:u}}).data,u);
  assert.equal(selectTodaySnapshot({requestedDate:u.date,authorityTodayDate:t.date,legacyToday:t}).error.code,'not_found');
  assert.equal(selectTodaySnapshot({authorityTodayDate:t.date,legacyToday:t}).data,t);
});
test('today date drift and invalid corrupted slots fail closed',()=>{
  assert.equal(selectTodaySnapshot({authorityTodayDate:'2026-12-26',legacyToday:t}).error.code,'not_found');
  assert.equal(selectTodaySnapshot({requestedDate:'2026-02-31'}).error.code,'validation');
  assert.equal(selectTodaySnapshot({requestedDate:u.date,snapshots:{[u.date]:t}}).error.code,'not_found');
});
test('update forecast at unchanged business revision and preserve other exact-date snapshots',()=>{
  const first=mergeTodaySnapshots({[t.date]:t},u);
  const newForecast={...u,forecast:{...u.forecast,maxC:6}};
  const second=mergeTodaySnapshots(first,newForecast);
  assert.equal(second[t.date],t);assert.equal(second[u.date],newForecast);
  assert.throws(()=>mergeTodaySnapshots(second,{...newForecast,syncVersion:4}),/Older business/);
  assert.throws(()=>mergeTodaySnapshots(second,{...newForecast,forecast:{date:t.date}}),/Forecast date/);
});
