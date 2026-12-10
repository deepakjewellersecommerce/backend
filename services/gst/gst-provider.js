const crypto=require('crypto');
class StubProvider {
  constructor(){this.name='STUB';this.government=false;}
  _id(payload){return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0,20).toUpperCase();}
  async submitInvoice(payload){const hash=this._id(payload);return {provider:'STUB',government:false,irn:`STUB-${hash}`,ackNo:`STUB-ACK-${hash.slice(0,10)}`,ackDate:new Date(),qrPayload:`NON-GOVERNMENT STUB QR STUB-${hash}`,signedInvoice:null};}
  async cancelInvoice(irn,reason){return {provider:'STUB',government:false,cancelledAt:new Date(),cancellationReason:reason,irn};}
  async submitEwayBill(payload){const hash=this._id(payload);return {provider:'STUB',government:false,ewbNo:`EWB-STUB-${hash}`,ewbDate:new Date(),validUpto:new Date(Date.now()+24*60*60*1000)};}
  async getStatus(){return {provider:'STUB',government:false,status:'UNKNOWN'};}
}
class NicProvider extends StubProvider { constructor(){super();this.name='NIC';} async submitInvoice(){throw new Error('NIC_PROVIDER_NOT_CONFIGURED');} async submitEwayBill(){throw new Error('NIC_PROVIDER_NOT_CONFIGURED');} }
class ClearTaxProvider extends StubProvider { constructor(){super();this.name='CLEARTAX';} async submitInvoice(){throw new Error('CLEARTAX_PROVIDER_NOT_CONFIGURED');} async submitEwayBill(){throw new Error('CLEARTAX_PROVIDER_NOT_CONFIGURED');} }
module.exports={StubProvider,NicProvider,ClearTaxProvider,createProvider(name){if(name==='NIC')return new NicProvider();if(name==='CLEARTAX')return new ClearTaxProvider();return new StubProvider();}};
