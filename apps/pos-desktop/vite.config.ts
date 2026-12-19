import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const profile=require('./electron/deployment-profile.cjs').loadProfile();
const {version}=require('./package.json');

export default defineConfig({
 plugins:[react()],
 base:'./',
 define:{
  __WALKIFY_DEPLOYMENT__:JSON.stringify({channel:profile.channel,datasetId:profile.datasetId,apiUrl:profile.apiUrl,version}),
 },
 server:{port:5173,strictPort:true,host:'127.0.0.1'}
});
