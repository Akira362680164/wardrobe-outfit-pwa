import {useEffect,useRef} from 'react';
import {Sun,Cloud,CloudSun,CloudMoon,CloudRain,CloudMoonRain,CloudLightning,CloudSnow,Moon,CloudFog,Wind,Thermometer} from 'lucide-react';
import {weatherScene} from '../utils/weatherScene';
import {createNaturalAtmosphere,type WeatherMotionController} from '../utils/naturalWeatherMotion.js';

export function WeatherIcon({code,night=false,size=21}:{code?:string;night?:boolean;size?:number}){
 const kind=weatherScene(code,night);
 const Icon=kind.scene==='night'?Moon
  :kind.scene==='sun'||kind.scene==='heat'?Sun
  :kind.scene==='partly'?(kind.night?CloudMoon:CloudSun)
  :kind.scene==='cloud'?(kind.night&&kind.density!=='high'?CloudMoon:Cloud)
  :kind.scene==='rain'||kind.scene==='rainnight'?(kind.night&&(kind.code===300||kind.code===301||kind.code===350||kind.code===351)?CloudMoonRain:CloudRain)
  :kind.scene==='thunder'?CloudLightning
  :kind.scene==='snow'||kind.scene==='mix'?CloudSnow
  :kind.scene==='dust'?Wind
  :kind.scene==='cold'?Thermometer
  :kind.scene==='fog'?CloudFog
  :Cloud;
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
 useEffect(()=>{controller.current?.setScene(kind.scene,kind.density,kind.night)},[kind.scene,kind.density,kind.night]);
 return <div className="wd-art wd-natural-art" data-scene={kind.scene} data-density={kind.density} data-night={kind.night?'true':'false'} aria-hidden="true"><canvas ref={ref} aria-hidden="true"/></div>;
}
