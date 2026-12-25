import type {WeatherScene} from './weatherScene';
export interface WeatherMotionStatus {scene:WeatherScene;night:boolean;active:boolean;visible:boolean;reduced:boolean;animating:boolean;width:number;height:number}
export interface WeatherMotionController {setScene(scene:WeatherScene,density:string,night?:boolean):void;setActive(value:boolean):void;getStatus():WeatherMotionStatus;dispose():void}
export function createNaturalAtmosphere(canvas:HTMLCanvasElement):WeatherMotionController|null;
