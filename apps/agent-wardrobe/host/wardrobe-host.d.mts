type Principal={userId:string;installationId:string};
type MaybePromise<T>=T|Promise<T>;
export interface WardrobeHostConfig {
  mode:"muse"|"dot";
  origin:string;
  apiBase:string;
  mountPath?:string;
  expectedPrincipal:Principal;
  authenticate:(request:Request)=>MaybePromise<Principal|null>;
  getGrant:(principal:Principal)=>MaybePromise<string|null>;
  verifyAccountBinding?:(principal:Principal,token:string)=>MaybePromise<boolean>;
  saveGrant?:(principal:Principal,input:{token:string;expectedToken:string|null;clientMutationId:string})=>MaybePromise<"stored"|"conflict">;
  fetchImpl?:(url:string,init:RequestInit)=>Promise<Response>;
}
export function createWardrobeHost(config:WardrobeHostConfig):(request:Request)=>Promise<Response|null>;
