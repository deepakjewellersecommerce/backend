const r=require("express").Router(),c=require("../controllers/pouch.controller"),{requireAdmin}=require("../middlewares/requireLogin");
r.post("/api/admin/inventory/pouches",requireAdmin("inventory.receive"),c.create);
r.get("/api/admin/inventory/pouches",requireAdmin("inventory.view"),c.list);
r.get("/api/admin/inventory/pouches/:id",requireAdmin("inventory.view"),c.get);
r.post("/api/admin/inventory/pouches/:id/reweigh",requireAdmin("inventory.adjust"),c.reweigh);
r.post("/api/admin/inventory/pouches/:id/split",requireAdmin("inventory.adjust"),c.split);
r.post("/api/admin/inventory/pouches/:id/merge",requireAdmin("inventory.adjust"),c.merge);
module.exports=r;
