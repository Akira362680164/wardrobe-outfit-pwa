import {useEffect,useRef} from 'react';
import {Sun,Cloud,CloudRain,CloudLightning,CloudSnow,Moon,CloudFog,Wind,Thermometer} from 'lucide-react';
import {weatherScene} from '../utils/weatherScene';
import {createNaturalAtmosphere,type WeatherMotionController} from '../utils/naturalWeatherMotion.js';

export function WeatherIcon({code,size=21}:{code?:string;size?:number}){
 const scene=weatherScene(code).scene;
 const Icon=scene==='sun'||scene==='heat'?Sun:scene==='night'?Moon:scene==='rain'||scene==='rainnight'?CloudRain:scene==='thunder'?CloudLightning:scene==='snow'||scene==='mix'?CloudSnow:scene==='dust'?Wind:scene==='cold'?Thermometer:scene==='fog'?CloudFog:Cloud;
 return <Icon className="wd-icon" size={size} aria-hidden="true"/>;
}
export function WeatherArt({code,night=false}:{code?:string;night?:boolean}){
 const ref=useRef<HTMLCanvasElement|null>(null),controller=useRef<WeatherMotionController|null>(null);
 const kind=weatherScene(code,night);
 useEffect(()=>{
  const canvas=ref.current;if(!canvas)return;
  const current=createNaturalAtmosphere(canvas);controller.current=current;
  return ()=>{current?.dispose();if(controller.current===current)controller.current=null;};
 },[]);
 useEffect(()=>{controller.current?.setScene(kind.scene,kind.density)},[kind.scene,kind.density]);
 return <div className="wd-art wd-natural-art" data-scene={kind.scene} data-density={kind.density} aria-hidden="true"><canvas ref={ref} aria-hidden="true"/></div>;
}
