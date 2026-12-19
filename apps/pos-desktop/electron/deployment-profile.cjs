'use strict';

const {createHash}=require('node:crypto');
const STAGING_API='https://walkify-api.onrender.com/api/v1';
const STAGING_DATASET='walkify-staging';
const QA_API='http://127.0.0.1:3002/api/v1';

function validateProfile(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||
    !['STAGING','LIVE'].includes(raw.channel)||
    typeof raw.datasetId!=='string'||!/^[a-z0-9][a-z0-9-]{2,62}$/.test(raw.datasetId)||
    typeof raw.apiUrl!=='string'){
  throw new Error('Invalid POS deployment profile');
 }
 const url=new URL(raw.apiUrl);
 if(url.protocol!=='https:'||url.username||url.password||url.port||url.search||url.hash||
    url.pathname!=='/api/v1'||raw.apiUrl!==url.href||
    !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(url.hostname)||
    url.hostname.endsWith('.localhost')||url.hostname.endsWith('.local')){
  throw new Error('POS deployment requires a canonical HTTPS API URL ending in /api/v1');
 }
 if(raw.channel==='STAGING'&&(raw.apiUrl!==STAGING_API||raw.datasetId!==STAGING_DATASET)){
  throw new Error('Staging profile must retain the current staging endpoint and dataset');
 }
 if(raw.channel==='LIVE'&&(url.origin===new URL(STAGING_API).origin||raw.datasetId===STAGING_DATASET)){
  throw new Error('Live POS cannot use staging endpoint or staging dataset ID');
 }
 const storageNamespace=raw.channel==='STAGING'?'pos-desktop-neon':
  'pos-live-'+createHash('sha256').update(JSON.stringify([raw.datasetId,raw.apiUrl])).digest('hex').slice(0,32);
 return Object.freeze({channel:raw.channel,datasetId:raw.datasetId,apiUrl:raw.apiUrl,
  apiOrigin:url.origin,storageNamespace});
}

function loadProfile(){
 return validateProfile(require('./deployment-profile.json'));
}

function activeApiUrl(profile,qa){
 return qa===true?QA_API:profile.apiUrl;
}

module.exports={validateProfile,loadProfile,activeApiUrl};
