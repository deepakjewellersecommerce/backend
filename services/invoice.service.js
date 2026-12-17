const fs=require('fs');const path=require('path');const templates=require('./invoice-template.service');
// Compatibility adapter for storefront/order callers. New admin invoices use
// TaxInvoice directly; legacy order PDFs share the configurable PDF renderer.
class InvoiceService {
  static async generateInvoice(order,buyer){
    const items=Array.isArray(order.items)&&order.items.length?order.items:(order.products||[]);
    const lines=items.map(item=>{const qty=Number(item.quantity)||1;const total=Number(item.lineTotal??item.price??item.priceAtOrder)||0;return {title:item.productTitle||item.product?.title||item.title||'Product',hsn:'7113',grossWeight:item.grossWeight,stoneWeight:item.stoneWeight,netWeight:item.netWeight,purity:item.purity,huid:item.huid,metalRate:item.metalRate,makingCharges:item.makingCharges,taxableValue:total/qty,amount:total};});
    const template=await templates.getDefault();const invoice={invoiceNumber:order.orderNumber||`INV-${String(order._id).slice(-8).toUpperCase()}`,seller:{legalName:template?.branding?.legalName||'DJ Jewellery',gstin:template?.gstin||''},buyer:{name:buyer?.name||'Customer'},lines,subtotal:Number(order.subtotal)||lines.reduce((s,x)=>s+x.amount,0),roundOff:0,grandTotal:Number(order.grandTotal)||Number(order.subtotal)||0,templateSnapshot:templates.snapshot(template)};
    const fileName=`invoice-${order._id}-${Date.now()}.pdf`;const tempDir=path.join(__dirname,'../temp');fs.mkdirSync(tempDir,{recursive:true});const filePath=path.join(tempDir,fileName);fs.writeFileSync(filePath,await templates.renderPdf(invoice));return {filePath,fileName};
  }
}
module.exports=InvoiceService;
