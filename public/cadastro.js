import { createRestaurantLocationController } from '/components/restaurant-location-controller.js';

const $ = (s) => document.querySelector(s);
const uid = () => crypto.randomUUID();
const state = { id:null, status:'draft', cuisines:[], hours:[], areas:[], tables:[], tableTypes:[], categories:[], products:[], images:[], locationMedia:[], layoutImageUrl:'', layoutImageData:'', ingredientCategories:[], ingredients:[], recipes:[], optionGroups:[], optionValues:[], catalogImports:[], allCuisines:[], ingredientCatalogCategories:[], ingredientCatalog:[], productCategoryCatalog:[] };
let pendingMedia = null;
let pendingTablePosition = null;
let selectedLayoutTableId = null;
let ingredientBaseLoaded = false;
let ingredientsSectionCollapsed = true;
function setIngredientsCollapsed(collapsed){
  ingredientsSectionCollapsed = Boolean(collapsed);
  const section = $('#ingredientsSection');
  const list = $('#ingredients');
  const btn = $('#toggleIngredientsSection');
  if(list) list.hidden = ingredientsSectionCollapsed;
  if(section) section.classList.toggle('is-collapsed', ingredientsSectionCollapsed);
  if(btn){
    const label = ingredientsSectionCollapsed ? 'Expandir ingredientes e ficha técnica' : 'Minimizar ingredientes e ficha técnica';
    btn.setAttribute('aria-expanded', String(!ingredientsSectionCollapsed));
    btn.setAttribute('title', label);
    btn.setAttribute('aria-label', label);
    const iconEl = btn.querySelector('.section-toggle-icon');
    const textEl = btn.querySelector('.section-toggle-text');
    if(iconEl) iconEl.textContent = ingredientsSectionCollapsed ? '+' : '−';
    if(textEl) textEl.textContent = ingredientsSectionCollapsed ? 'Expandir' : 'Minimizar';
  }
}
const labels = {1:'Segunda',2:'Terça',3:'Quarta',4:'Quinta',5:'Sexta',6:'Sábado',7:'Domingo'};
const option = (items, selected, value='id', name='name') => `<option value="">Selecione</option>${items.map(x=>`<option value="${x[value]}" ${x[value]===selected?'selected':''}>${x[name]}</option>`).join('')}`;
const productCategoryOption = (selected, adding=false) => `${option(state.categories,selected)}<option value="__new_category__" ${adding?'selected':''}>+ Categoria</option>`;
let noticeTimeout = null;
function notice(message, error=false){ const container=$('#notice'); if(!container)return; container.innerHTML=`<div class="notice ${error?'error':''}">${message}</div>`; if(noticeTimeout)clearTimeout(noticeTimeout); if(!error) noticeTimeout=setTimeout(()=>{ container.innerHTML=''; }, 4000); }
const locationCtrl = createRestaurantLocationController({ notice });
function renderMap(){ locationCtrl.render(); }
function seedProductCategories(){if(state.categories.length||!state.productCategoryCatalog.length)return;state.categories=state.productCategoryCatalog.map((category,index)=>({id:uid(),name:category.name,sort_order:index+1,active:true}));}
function updatePublishButton(status){ const btn=$('#publishRestaurantBottom'); const eyebrow=$('#formStatusEyebrow')||$('.editor-head .eyebrow'); const isPublished=(status==='published'); if(btn){ btn.className=isPublished?'button ghost':'button'; } if(eyebrow){ eyebrow.textContent=isPublished?'PUBLICADO':'RASCUNHO'; } }
function reset(){ productFilter.q=''; productFilter.categoryId=''; expandedProductCategoryId=null; closeProductModal(true); closeIngredientModal(true); setIngredientsCollapsed(true); resetMirePanel(); state.id=null; state.status='draft'; localStorage.removeItem('booking_selected_restaurant_id'); try{ const url=new URL(window.location); url.searchParams.delete('id'); window.history.replaceState({},'',url); }catch(_){} selectedLayoutTableId=null; state.layoutImageUrl='';state.layoutImageData='';ingredientBaseLoaded=false; for(const k of ['cuisines','hours','areas','tables','categories','products','images','locationMedia','ingredientCategories','ingredients','recipes','optionGroups','optionValues','catalogImports']) state[k]=[]; seedProductCategories(); ensureIngredientBase(); $('#restaurantForm').reset(); if($('#tabletPinHint'))$('#tabletPinHint').textContent='Protege a desvinculação dos tablets nas mesas.'; locationCtrl.reset(); $('#formTitle').textContent='Novo restaurante'; $('#editRestaurant').hidden=true; $('#deleteRestaurant').hidden=true; updatePublishButton('draft'); renderAll(); }
function renderCuisines(){ $('#cuisineChoices').innerHTML=state.allCuisines.map(c=>`<label class="choice"><input type="checkbox" data-cuisine="${c.id}" ${state.cuisines.some(x=>x.id===c.id)?'checked':''}>${c.name}</label>`).join(''); }
function row(type, fields, item){ return `<article class="repeat-row ${fields.length===3?'fields-3':fields.length>=5?'fields-5':''}" data-type="${type}" data-id="${item.id}">${fields.join('')}<button type="button" class="remove-row" aria-label="Remover">×</button></article>`; }
const input=(key,label,value='',type='text')=>`<label>${label}<input data-field="${key}" type="${type}" value="${value??''}"></label>`;
const select=(key,label,content)=>`<label>${label}<select data-field="${key}">${content}</select></label>`;
const check=(key,label,checked)=>`<label>${label}<select data-field="${key}"><option value="1" ${checked?'selected':''}>Sim</option><option value="0" ${!checked?'selected':''}>Não</option></select></label>`;
function renderHours(){ $('#hours').innerHTML=state.hours.map(h=>row('hours',[select('weekday','Dia',Object.entries(labels).map(([v,n])=>`<option value="${v}" ${+v===+h.weekday?'selected':''}>${n}</option>`).join('')),input('opens_at','Abre',h.opens_at,'time'),input('closes_at','Fecha',h.closes_at,'time'),check('is_closed','Fechado',!!h.is_closed),input('notes','Observações',h.notes)],h)).join('') || '<p class="help">Nenhum horário cadastrado.</p>'; }
function renderAreas(){ $('#areas').innerHTML=state.areas.map(a=>row('areas',[input('name','Nome da área',a.name),select('kind','Ambiente',`<option value="indoor" ${a.kind==='indoor'?'selected':''}>Interno</option><option value="outdoor" ${a.kind==='outdoor'?'selected':''}>Externo</option><option value="terrace" ${a.kind==='terrace'?'selected':''}>Terraço</option>`),check('climate_controlled','Climatizada',!!a.climate_controlled),check('heated','Aquecida',!!a.heated),check('active','Ativa',a.active!==false)],a)).join('') || '<p class="help">Nenhuma área cadastrada.</p>'; }
function areaKindOptions(selected){return `<option value="indoor" ${selected==='indoor'?'selected':''}>Interna</option><option value="outdoor" ${selected==='outdoor'?'selected':''}>Externa</option><option value="terrace" ${selected==='terrace'?'selected':''}>Terraço</option>`;}
function ensureAreaForKind(kind){let area=state.areas.find(item=>item.kind===kind&&item.active!==false);if(!area){const names={indoor:'Salão principal',outdoor:'Área externa',terrace:'Terraço'};area={...defaults('areas'),name:names[kind]||'Salão',kind,active:true};state.areas.push(area);}return area;}
function renderTables(){ const target=$('#tables');if(!target)return;target.innerHTML=state.tables.length?`<div class="table-list-head"><span>Número da mesa</span><span>Área</span><span>Climatizado</span><span>Aquecido</span><span>Ações</span></div>${state.tables.map(table=>{const area=state.areas.find(item=>item.id===table.area_id);const kind=table.kind||area?.kind||'indoor';const isClim=table.climate_controlled!=null?Boolean(table.climate_controlled):Boolean(area?.climate_controlled);const isHeated=table.heated!=null?Boolean(table.heated):Boolean(area?.heated);return `<article class="table-list-row" data-table-summary-id="${table.id}"><input data-table-field="table_code" value="${escHtml(table.table_code??'')}" aria-label="Número da mesa"><select data-table-field="kind" aria-label="Área">${areaKindOptions(kind)}</select><select data-table-field="climate_controlled" aria-label="Climatizado"><option value="1" ${isClim?'selected':''}>Sim</option><option value="0" ${!isClim?'selected':''}>Não</option></select><select data-table-field="heated" aria-label="Aquecido"><option value="1" ${isHeated?'selected':''}>Sim</option><option value="0" ${!isHeated?'selected':''}>Não</option></select><div class="table-row-actions"><button type="button" class="show-table-qr" data-show-table-qr="${table.id}" title="Mostrar QR Code de pareamento da mesa">Mostrar QR</button><button type="button" class="remove-table" data-remove-table="${table.id}" aria-label="Remover mesa">−</button></div></article>`;}).join('')}`:'<p class="help">Nenhuma mesa posicionada no layout.</p>'; }
function tableTypeIcon(key){const square=key.startsWith('square');const count=Number(key.match(/-(\d)$/)?.[1]||4);const seats={2:[[27,3],[27,51]],4:[[27,3],[51,27],[27,51],[3,27]],6:[[27,2],[47,14],[47,41],[27,53],[7,41],[7,14]]}[count];const surface=square?'<rect x="17" y="17" width="30" height="30" rx="3" fill="none" stroke="currentColor" stroke-width="3"/>':'<circle cx="32" cy="32" r="17" fill="none" stroke="currentColor" stroke-width="3"/>';const chairs=seats.map(([x,y])=>`<rect x="${x}" y="${y}" width="10" height="10" rx="2" fill="currentColor"/>`).join('');const high=key.includes('-high-')?'<path d="M22 32h20M32 15v34" stroke="currentColor" stroke-width="2" stroke-dasharray="3 3"/>':'';return `<svg viewBox="0 0 64 64" aria-hidden="true">${surface}${chairs}${high}</svg>`;}
function renderTableTypes(){const target=$('#tableTypes');if(!target)return;target.innerHTML=state.tableTypes.map(type=>`<button type="button" class="table-type-icon" aria-label="${type.name}" title="${type.name}">${tableTypeIcon(type.icon_key)}</button>`).join('')||'<p class="help">Nenhum tipo de mesa disponível.</p>';}
function layoutTableMarkup(table){const type=state.tableTypes.find(item=>item.id===table.table_type_id);if(!type||table.layout_x==null||table.layout_y==null)return '';const isSelected=selectedLayoutTableId===table.id;const removeBadge=isSelected?`<button type="button" class="layout-table-remove-badge" data-remove-table="${table.id}" title="Remover ${table.table_code}" aria-label="Remover ${table.table_code}">−</button>`:'';return `<div class="layout-table-container ${isSelected?'selected':''}" style="left:${Number(table.layout_x)}%;top:${Number(table.layout_y)}%"><button type="button" class="layout-table ${isSelected?'selected':''}" data-layout-table="${table.id}" aria-label="${type.name}, ${table.table_code}">${tableTypeIcon(type.icon_key)}</button>${removeBadge}</div>`;}
function renderRestaurantLayout(){const target=$('#restaurantLayout');if(!target)return;const source=state.layoutImageData||state.layoutImageUrl;target.innerHTML=source?`<div class="restaurant-layout-canvas" id="restaurantLayoutCanvas" data-layout-canvas role="button" tabindex="0" aria-label="Layout do restaurante. Clique para adicionar uma mesa."><img src="${source}" alt="Layout do restaurante">${state.tables.map(layoutTableMarkup).join('')}</div>`:'<p class="help">Envie um layout para posicionar as mesas.</p>';}
function renderCategories(){}
function escHtml(v){ return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
let productModalState = null;
let expandedProductCategoryId = null;
let ingredientModalCategoryId = null;
let ingredientModalSaving = false;
const productFilter = { q: '', categoryId: '' };
function recipeCost(productId, recipesList = state.recipes){return recipesList.filter(recipe=>recipe.product_id===productId&&recipe.kind==='fixed').reduce((sum,recipe)=>{const ingredient=state.ingredients.find(item=>item.id===recipe.ingredient_id);return sum+(ingredient&&Number(ingredient.content_quantity)>0&&Number.isFinite(Number(ingredient.purchase_price_pyg))?Number(recipe.quantity)*Number(ingredient.purchase_price_pyg)/Number(ingredient.content_quantity):0);},0);}
function usageUnit(unit){return unit==='L'?'l':unit==='kg'?'kg':unit==='un'?'un':'g';}
function ingredientFromCatalog(item,restaurantCategoryId=''){return {...defaults('ingredients'),catalog_code:item.code,category_id:item.category_id,restaurant_category_id:restaurantCategoryId,name:item.name+(item.specification?` — ${item.specification}`:''),specification:item.specification||'',unit:usageUnit(item.content_unit),purchase_unit:item.purchase_unit||'',content_quantity:item.content_quantity||1,content_unit:item.content_unit||'',purchase_price_pyg:0,notes:''};}
function ensureIngredientBase(){if(ingredientBaseLoaded||!state.ingredientCatalog.length)return;const bySource=new Map(state.ingredientCategories.filter(category=>category.source_category_id).map(category=>[category.source_category_id,category]));for(const source of state.ingredientCatalogCategories){if(!bySource.has(source.id)){const category={id:uid(),name:source.name,sort_order:state.ingredientCategories.length+1,active:true,source_category_id:source.id};state.ingredientCategories.push(category);bySource.set(source.id,category);}}let fallback=state.ingredientCategories.find(category=>category.name==='Sem categoria');for(const ingredient of state.ingredients){if(ingredient.restaurant_category_id)continue;const category=bySource.get(ingredient.category_id)||fallback;if(category)ingredient.restaurant_category_id=category.id;else{fallback={id:uid(),name:'Sem categoria',sort_order:state.ingredientCategories.length+1,active:true};state.ingredientCategories.push(fallback);ingredient.restaurant_category_id=fallback.id;}}for(const item of state.ingredientCatalog){if(!state.ingredients.some(ingredient=>ingredient.catalog_code===item.code))state.ingredients.push(ingredientFromCatalog(item,bySource.get(item.category_id)?.id||fallback?.id||''));}ingredientBaseLoaded=true;}
function orderedIngredientCategories(){return [...state.ingredientCategories].sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''),'pt-BR',{sensitivity:'base'}));}
function normalizeIngredientCategoryOrder(){orderedIngredientCategories().forEach((category,index)=>{category.sort_order=index+1;});}
function recipeIngredientOption(selected){return `<option value="">Selecione</option>${orderedIngredientCategories().map(category=>{const entries=state.ingredients.filter(item=>item.restaurant_category_id===category.id).map(item=>`<option value="${item.id}" ${item.id===selected?'selected':''}>${item.name}</option>`).join('');return entries?`<optgroup label="${category.name}">${entries}</optgroup>`:'';}).join('')}`;}
function sortedProductCategories(){
  return [...state.categories].sort((a,b)=>Number(a.sort_order||0)-Number(b.sort_order||0)||String(a.name||'').localeCompare(String(b.name||''),'pt-BR'));
}
function populatedCategoryIds(){
  const withProducts=new Set(state.products.map(p=>p.category_id).filter(Boolean));
  return sortedProductCategories().filter(c=>withProducts.has(c.id)).map(c=>c.id);
}
function normalizeCategorySortOrders(orderedPopulatedIds){
  const rankMap=new Map(orderedPopulatedIds.map((id,idx)=>[id,idx+1]));
  let nextOrder=orderedPopulatedIds.length+1;
  for(const cat of sortedProductCategories()){
    if(!rankMap.has(cat.id)) rankMap.set(cat.id,nextOrder++);
  }
  state.categories=state.categories
    .map(c=>({...c,sort_order:rankMap.get(c.id)??Number(c.sort_order||0)}))
    .sort((a,b)=>Number(a.sort_order||0)-Number(b.sort_order||0)||String(a.name||'').localeCompare(String(b.name||''),'pt-BR'));
}
let categoryOrderSaving=false;
async function moveProductCategory(categoryId, action){
  if(categoryOrderSaving)return;
  const ids=populatedCategoryIds();
  const idx=ids.indexOf(categoryId);
  if(idx<0)return;
  const nextIds=[...ids];
  if(action==='primary'){
    if(idx===0)return;
    nextIds.splice(idx,1);
    nextIds.unshift(categoryId);
  }else if(action==='up'){
    if(idx<=0)return;
    [nextIds[idx-1],nextIds[idx]]=[nextIds[idx],nextIds[idx-1]];
  }else if(action==='down'){
    if(idx>=nextIds.length-1)return;
    [nextIds[idx],nextIds[idx+1]]=[nextIds[idx+1],nextIds[idx]];
  }else{
    return;
  }
  const prevCategories=state.categories.map(c=>({...c}));
  normalizeCategorySortOrders(nextIds);
  renderProducts();
  const movedCat=state.categories.find(c=>c.id===categoryId);
  const successMsg=action==='primary'
    ? `“${movedCat?.name||'Categoria'}” definida como categoria principal (abrirá expandida na página do restaurante).`
    : 'Ordem de prioridade das categorias atualizada.';
  if(!state.id){
    notice(`${successMsg} Salve o restaurante para gravar no banco.`);
    return;
  }
  categoryOrderSaving=true;
  try{
    const response=await fetch(`/api/restaurants/${state.id}/categories/order`,{
      method:'PATCH',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({categories:state.categories.map(c=>({id:c.id,sort_order:c.sort_order}))})
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(data.error||'Não foi possível salvar a ordem das categorias.');
    notice(successMsg);
  }catch(err){
    state.categories=prevCategories;
    renderProducts();
    notice(err?.message||'Erro ao atualizar a ordem das categorias.',true);
  }finally{
    categoryOrderSaving=false;
  }
}
function renderProducts(){
  const catFilter=$('#productCategoryFilter');
  const searchInput=$('#productSearchInput');
  const countLabel=$('#productsCountLabel');
  const sortedCats=sortedProductCategories();
  if(catFilter){
    catFilter.innerHTML=`<option value="">Todas as categorias</option>${sortedCats.map(c=>`<option value="${escHtml(c.id)}" ${c.id===productFilter.categoryId?'selected':''}>${escHtml(c.name)}</option>`).join('')}`;
    if(productFilter.categoryId && !sortedCats.some(c=>c.id===productFilter.categoryId)) productFilter.categoryId='';
  }
  if(searchInput && searchInput.value!==productFilter.q) searchInput.value=productFilter.q;
  const q=productFilter.q.trim().toLocaleLowerCase('pt-BR');
  const filtered=state.products.filter(p=>{
    if(productFilter.categoryId && p.category_id!==productFilter.categoryId) return false;
    if(q){
      const name=String(p.name||'').toLocaleLowerCase('pt-BR');
      const desc=String(p.description||'').toLocaleLowerCase('pt-BR');
      if(!name.includes(q) && !desc.includes(q)) return false;
    }
    return true;
  });
  if(countLabel){
    const total=state.products.length;
    countLabel.textContent=total===0?'0 produtos':(filtered.length===total?`${total} ${total===1?'produto':'produtos'}`:`${filtered.length} de ${total}`);
  }
  const container=$('#products');
  if(!container)return;
  if(!state.products.length){
    container.innerHTML='<p class="help">Nenhum produto cadastrado. Clique em “+ Produto” para cadastrar.</p>';
    return;
  }
  if(!filtered.length){
    container.innerHTML='<p class="help">Nenhum produto encontrado para os filtros aplicados.</p>';
    return;
  }

  const groupsMap=new Map();
  for(const cat of sortedCats){
    groupsMap.set(cat.id,{id:cat.id,name:cat.name,items:[]});
  }
  for(const p of filtered){
    const key=groupsMap.has(p.category_id)?p.category_id:'__uncategorized__';
    if(!groupsMap.has(key)) groupsMap.set(key,{id:'__uncategorized__',name:'Sem categoria',items:[]});
    groupsMap.get(key).items.push(p);
  }
  const visibleGroups=[...groupsMap.values()].filter(g=>g.items.length>0);

  const renderCard=p=>{
    const categoryName=state.categories.find(c=>c.id===p.category_id)?.name||'Sem categoria';
    const mediaList=[...state.images].filter(m=>m.product_id===p.id&&(m.upload_data||m.image_url)).sort((a,b)=>Number(a.sort_order||0)-Number(b.sort_order||0));
    const firstImg=mediaList.find(m=>(m.media_type||'image')==='image')||mediaList[0];
    const thumbSrc=firstImg?(firstImg.upload_data||firstImg.image_url):'';
    const thumbHtml=thumbSrc?((firstImg.media_type||'image')==='video'?`<video src="${escHtml(thumbSrc)}" muted preload="metadata"></video>`:`<img src="${escHtml(thumbSrc)}" alt="${escHtml(p.name)}">`):'🍽️';
    const isActive=p.active!==false&&p.active!==0;
    const statusPill=!isActive?'<span class="product-status-pill inactive">Inativo</span>':(p.availability_status==='unavailable'?'<span class="product-status-pill unavailable">Indisponível</span>':'<span class="product-status-pill available">Disponível</span>');
    const prep=p.preparation_time_target_min?` · ${Number(p.preparation_time_target_min)} min`:'';
    const recipeCount=state.recipes.filter(r=>r.product_id===p.id&&r.ingredient_id).length;
    const ingInfo=recipeCount?` · ${recipeCount} ${recipeCount===1?'ingrediente':'ingredientes'}`:'';
    return `<article class="product-compact-card" data-product-card="${escHtml(p.id)}">
      <div class="product-compact-thumb">${thumbHtml}</div>
      <div class="product-compact-info">
        <div class="product-compact-title"><strong>${escHtml(p.name||'Produto sem nome')}</strong>${statusPill}</div>
        <div class="product-compact-meta"><span>${escHtml(categoryName)}</span><span>·</span><strong>₲ ${Number(p.price||0).toLocaleString('pt-BR')}</strong><span>${prep}${ingInfo}</span></div>
      </div>
      <div class="product-compact-actions">
        <button type="button" class="button small secondary" data-edit-product="${escHtml(p.id)}">Editar</button>
        <button type="button" class="button small ghost danger" data-delete-product="${escHtml(p.id)}">Excluir</button>
      </div>
    </article>`;
  };

  const populatedIds=populatedCategoryIds();
  const isFiltered=Boolean(q || productFilter.categoryId);

  container.innerHTML=visibleGroups.map(group=>{
    const isExpanded=Boolean(q)
      ? true
      : (productFilter.categoryId ? group.id===productFilter.categoryId : group.id===expandedProductCategoryId);
    const countText=`${group.items.length} ${group.items.length===1?'produto':'produtos'}`;
    const isKnownCat=group.id!=='__uncategorized__';
    const rankIdx=isKnownCat?populatedIds.indexOf(group.id):-1;
    const isPrimary=rankIdx===0;
    const primaryBadge=isPrimary
      ? '<span class="category-primary-badge" title="Categoria principal (abre expandida na página do restaurante)">★ Principal</span>'
      : '';
    const priorityControls=(isKnownCat && populatedIds.length>1 && !isFiltered)
      ? `${!isPrimary?`<button type="button" class="button small ghost category-priority-btn" data-category-priority="primary" data-category-id="${escHtml(group.id)}" title="Definir como categoria principal (topo e expandida)" aria-label="Tornar ${escHtml(group.name)} principal">★</button>`:''}<button type="button" class="button small ghost category-order-btn" data-category-priority="up" data-category-id="${escHtml(group.id)}" ${rankIdx<=0?'disabled':''} title="Mover categoria para cima" aria-label="Mover ${escHtml(group.name)} para cima">↑</button><button type="button" class="button small ghost category-order-btn" data-category-priority="down" data-category-id="${escHtml(group.id)}" ${rankIdx<0||rankIdx>=populatedIds.length-1?'disabled':''} title="Mover categoria para baixo" aria-label="Mover ${escHtml(group.name)} para baixo">↓</button>`
      : '';
    const addDirectBtn=isKnownCat
      ? `<button type="button" class="button small" data-add-product-category="${escHtml(group.id)}">+ Produto</button>`
      : '';
    return `<section class="product-category-group ${isExpanded?'is-open':''}" data-product-category-group="${escHtml(group.id)}">
      <div class="product-category-header">
        <button type="button" class="product-category-toggle" data-toggle-product-category="${escHtml(group.id)}" aria-expanded="${isExpanded?'true':'false'}">
          <span class="product-category-title"><strong>${escHtml(group.name)}</strong><span class="product-category-count">${countText}</span>${primaryBadge}</span>
          <span class="product-category-chevron">${isExpanded?'Recolher ▴':'Expandir ▾'}</span>
        </button>
        <div class="product-category-actions">${priorityControls}${addDirectBtn}</div>
      </div>
      <div class="product-category-body" ${isExpanded?'':'hidden'}>
        ${group.items.map(renderCard).join('')}
      </div>
    </section>`;
  }).join('');
}
function setProductModalError(msg){
  const el=$('#productModalError');
  if(!el)return;
  if(!msg){ el.hidden=true; el.textContent=''; return; }
  el.textContent=msg;
  el.hidden=false;
}
function modalRecipeRowMarkup(recipe){
  const ingredient=state.ingredients.find(item=>item.id===recipe.ingredient_id);
  const unit=ingredient?.unit||'—';
  return `<article class="repeat-row ingredient-entry" data-modal-recipe-id="${escHtml(recipe.id)}"><label>Ingrediente<select data-modal-recipe-field="ingredient_id">${recipeIngredientOption(recipe.ingredient_id)}</select></label><label>Quantidade<input data-modal-recipe-field="quantity" type="number" step="any" min="0" value="${escHtml(recipe.quantity??0)}"></label><label>Unidade<input value="${escHtml(unit)}" readonly aria-label="Unidade de uso do ingrediente"></label><button type="button" class="remove-row" data-modal-remove-recipe="${escHtml(recipe.id)}" aria-label="Remover ingrediente">×</button></article>`;
}
function modalMediaGalleryMarkup(productId, imagesList){
  const media=[...imagesList].filter(item=>item.product_id===productId&&(item.upload_data||item.image_url)).sort((a,b)=>Number(a.sort_order||0)-Number(b.sort_order||0));
  return media.length?media.map(item=>{
    const type=item.media_type||'image';
    const src=item.upload_data||item.image_url;
    const preview=type==='video'?`<video src="${escHtml(src)}" muted preload="metadata"></video>`:`<img src="${escHtml(src)}" alt="Imagem do produto">`;
    return `<div class="media-thumb-wrap"><button type="button" class="media-thumb" data-preview-media="${escHtml(item.id)}" aria-label="Ampliar ${type==='video'?'vídeo':'imagem'}">${preview}</button><button type="button" class="media-thumb-remove" data-modal-remove-media="${escHtml(item.id)}" aria-label="Remover mídia">×</button></div>`;
  }).join(''):'<p class="help media-gallery-empty">Nenhuma mídia enviada para este produto.</p>';
}
function renderProductModalBody(){
  const bodyEl=$('#productModalBody');
  if(!bodyEl||!productModalState)return;
  const p=productModalState.product;
  const recipes=productModalState.recipes;
  const images=productModalState.images;
  const catOptions=productCategoryOption(p.category_id,!!p._showNewCategory);
  const isPrepLocked=productModalState.mode==='edit' && productModalState.initialPrepTime!==null && productModalState.initialPrepTime!==undefined && productModalState.initialPrepTime!=='';
  const prepSamples=Number(p.prep_time_samples_count||0);
  const prepCalVal=p.prep_time_calibrated_min!==null && p.prep_time_calibrated_min!==undefined ? Number(p.prep_time_calibrated_min) : null;
  const prepHint=isPrepLocked
    ? (prepSamples>0 && prepCalVal!==null
        ? `Calibrado pela cozinha (${prepSamples} ${prepSamples===1?'pedido':'pedidos'} · média ${prepCalVal.toFixed(1).replace('.',',')} min)`
        : 'Definido no cadastro · calibração automática pela cozinha')
    : 'Preenchido uma única vez; após salvo, calibra automaticamente pela cozinha.';
  const prepInputAttrs=isPrepLocked
    ? 'readonly class="prep-time-locked" title="Definido no cadastro e calibrado automaticamente pela cozinha"'
    : 'max="240"';
  bodyEl.innerHTML=`
    <div class="product-modal-grid">
      <label>Categoria*<select data-modal-field="category_id">${catOptions}</select></label>
      ${p._showNewCategory?`<label>Nome nova categoria*<input data-modal-field="new_category_name" type="text" value="${escHtml(p.new_category_name)}" placeholder="Ex.: Sobremesas"></label>`:''}
      <label>Nome no cardápio*<input data-modal-field="name" type="text" value="${escHtml(p.name)}" placeholder="Ex.: Picanha na brasa"></label>
      <label>Preço (PYG)*<input data-modal-field="price" type="number" min="0" step="any" value="${escHtml(p.price??0)}"></label>
      <label>Preparo (min)<input data-modal-field="preparation_time_target_min" type="number" min="0" value="${escHtml(p.preparation_time_target_min)}" ${prepInputAttrs}><small class="prep-time-hint">${escHtml(prepHint)}</small></label>
      <label>Disponibilidade<select data-modal-field="availability_status"><option value="available" ${p.availability_status!=='unavailable'?'selected':''}>Disponível</option><option value="unavailable" ${p.availability_status==='unavailable'?'selected':''}>Indisponível</option></select></label>
      <label>Ativo<select data-modal-field="active"><option value="1" ${p.active!==false&&p.active!==0?'selected':''}>Sim</option><option value="0" ${p.active===false||p.active===0?'selected':''}>Não</option></select></label>
      <label>Incluir (Sim/Não)<select data-modal-field="allows_inclusions"><option value="1" ${p.allows_inclusions===1||p.allows_inclusions===true||p.allows_inclusions==='1'?'selected':''}>Sim</option><option value="0" ${!(p.allows_inclusions===1||p.allows_inclusions===true||p.allows_inclusions==='1')?'selected':''}>Não</option></select></label>
      <label class="wide">Descrição<textarea data-modal-field="description" placeholder="Descreva os detalhes, acompanhamentos ou diferenciais do produto">${escHtml(p.description)}</textarea></label>
    </div>
    <section class="product-ingredients">
      <div class="section-title nested">
        <div><h4>Ingredientes</h4><p class="help">Selecione ingredientes já cadastrados e informe a quantidade usada.</p></div>
        <button type="button" class="button small" data-modal-add-recipe>+ Ingrediente</button>
      </div>
      <div class="repeat-list">${recipes.map(modalRecipeRowMarkup).join('')||'<p class="help">Nenhum ingrediente informado.</p>'}</div>
      <p class="ingredient-meta">Custo fixo estimado: ₲ ${Math.round(recipeCost(p.id,recipes)).toLocaleString('pt-BR')}</p>
    </section>
    <section class="product-media">
      <div class="section-title nested">
        <div><h4>Imagens e vídeo</h4><p class="help">Até 5 imagens e 1 vídeo para este produto.</p></div>
        <button type="button" class="button small" data-modal-add-media>+ Adicionar mídia</button>
      </div>
      <div class="media-gallery" aria-live="polite">${modalMediaGalleryMarkup(p.id,images)}</div>
    </section>
  `;
}
function collectProductModalDraft(){
  if(!productModalState)return;
  const bodyEl=$('#productModalBody');
  if(!bodyEl)return;
  const p=productModalState.product;
  bodyEl.querySelectorAll('[data-modal-field]').forEach(f=>{
    if(f.dataset.modalField==='preparation_time_target_min' && f.readOnly) return;
    let v=f.value;
    if(['price','preparation_time_target_min'].includes(f.dataset.modalField)) v=v===''?'':Number(v);
    if(['active','allows_inclusions'].includes(f.dataset.modalField)) v=v==='1';
    p[f.dataset.modalField]=v;
  });
  bodyEl.querySelectorAll('[data-modal-recipe-id]').forEach(rowEl=>{
    const rec=productModalState.recipes.find(r=>r.id===rowEl.dataset.modalRecipeId);
    if(!rec)return;
    const ingEl=rowEl.querySelector('[data-modal-recipe-field="ingredient_id"]');
    const qtyEl=rowEl.querySelector('[data-modal-recipe-field="quantity"]');
    if(ingEl) rec.ingredient_id=ingEl.value;
    if(qtyEl) rec.quantity=qtyEl.value===''?0:Number(qtyEl.value);
  });
}
function openProductModal(productId=null, preselectedCategoryId=''){
  const existing=productId?state.products.find(p=>p.id===productId):null;
  if(productId&&!existing)return;
  const product=existing?{...existing}:{...defaults('products'),category_id:preselectedCategoryId||productFilter.categoryId||state.categories[0]?.id||''};
  const recipes=existing?state.recipes.filter(r=>r.product_id===productId).map(r=>({...r})):[];
  const images=existing?state.images.filter(i=>i.product_id===productId).map(i=>({...i})):[];
  productModalState={mode:existing?'edit':'create',product,recipes,images,initialPrepTime:existing?existing.preparation_time_target_min:null,saving:false};
  $('#productModalTitle').textContent=existing?'Editar produto':'Novo produto';
  $('#productModalSave').textContent=existing?'Salvar alterações':'Cadastrar produto';
  $('#productModalSave').disabled=false;
  setProductModalError('');
  renderProductModalBody();
  $('#productModal').hidden=false;
  requestAnimationFrame(()=>$('#productModalBody [data-modal-field="name"]')?.focus());
}
function closeProductModal(force=false){
  if(!force&&productModalState?.saving)return;
  productModalState=null;
  const modal=$('#productModal');
  if(modal) modal.hidden=true;
  const bodyEl=$('#productModalBody');
  if(bodyEl) bodyEl.innerHTML='';
  setProductModalError('');
}
async function saveProductModal(){
  if(!productModalState||productModalState.saving)return;
  collectProductModalDraft();
  setProductModalError('');
  const p=productModalState.product;
  const prodName=String(p.name||'').trim();
  if(!prodName) return setProductModalError('Informe o nome do produto.');
  const priceNum=p.price===''||p.price==null?NaN:Number(p.price);
  if(!Number.isFinite(priceNum)||priceNum<0) return setProductModalError('Informe um preço válido (maior ou igual a zero).');
  p.name=prodName;
  p.price=priceNum;
  const prevCategories=state.categories.map(c=>({...c}));
  const prevProducts=state.products.map(x=>({...x}));
  const prevRecipes=state.recipes.map(x=>({...x}));
  const prevImages=state.images.map(x=>({...x}));
  if(p._showNewCategory){
    const catName=String(p.new_category_name||'').trim();
    if(!catName) return setProductModalError('Informe o nome da nova categoria.');
    const foundCat=state.categories.find(c=>c.name.localeCompare(catName,'pt-BR',{sensitivity:'accent'})===0);
    const cat=foundCat||{id:uid(),name:catName,sort_order:state.categories.length+1,active:true};
    if(!foundCat) state.categories.push(cat);
    p.category_id=cat.id;
    delete p._showNewCategory;
    delete p.new_category_name;
  }
  if(!p.category_id) return setProductModalError('Selecione a categoria do produto.');
  const cleanRecipes=productModalState.recipes.filter(r=>r.ingredient_id);
  if(productModalState.mode==='create'){
    state.products.unshift(p);
  }else{
    state.products=state.products.map(x=>x.id===p.id?p:x);
  }
  state.recipes=[...state.recipes.filter(r=>r.product_id!==p.id),...cleanRecipes];
  state.images=[...state.images.filter(i=>i.product_id!==p.id),...productModalState.images];
  const isEditMode=productModalState.mode==='edit';
  if(!state.id){
    expandedProductCategoryId=p.category_id||'__uncategorized__';
    closeProductModal(true);
    renderProducts();
    notice(isEditMode?'Produto atualizado. Salve o restaurante para gravar no banco.':'Produto adicionado ao cardápio. Salve o restaurante para gravar no banco.');
    return;
  }
  productModalState.saving=true;
  const saveBtn=$('#productModalSave');
  const prevLabel=saveBtn.textContent;
  saveBtn.disabled=true;
  saveBtn.textContent='Salvando...';
  try{
    const response=await fetch(`/api/restaurants/${state.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload(state.status||'draft'))});
    const rawText=await response.text();
    let data={};
    try{data=rawText?JSON.parse(rawText):{};}catch(_){throw new Error(response.status===413?'O tamanho das imagens ultrapassou o limite de 4,5 MB por envio.':'Resposta inválida do servidor.');}
    if(!response.ok) throw new Error(data.error||'Não foi possível salvar o produto no banco de dados.');
    if(Array.isArray(data.images)) state.images=data.images;
    if(Array.isArray(data.locationMedia)) state.locationMedia=data.locationMedia;
    const isEdit=productModalState.mode==='edit';
    expandedProductCategoryId=p.category_id||'__uncategorized__';
    closeProductModal(true);
    renderProducts();
    await listRestaurants();
    notice(isEdit?'Produto atualizado com sucesso.':'Produto cadastrado com sucesso.');
  }catch(err){
    state.categories=prevCategories;
    state.products=prevProducts;
    state.recipes=prevRecipes;
    state.images=prevImages;
    if(productModalState) productModalState.saving=false;
    saveBtn.disabled=false;
    saveBtn.textContent=prevLabel;
    setProductModalError(err?.message||'Erro ao salvar o produto.');
  }
}
function renderPizzaOptions(){const target=$('#pizzaOptionsSummary');if(!target)return;const groups=state.optionGroups||[];target.innerHTML=groups.length?`<section class="option-summary"><h4>Opções de pizza importadas</h4><p class="help">As opções são aplicadas por categoria. Custos adicionais permanecem em ₲ 0 até a configuração do restaurante.</p><div class="option-summary-grid">${groups.map(group=>`<div><strong>${group.name}</strong><span>${(state.optionValues||[]).filter(value=>value.group_id===group.id).length} opções · ${group.category_name}</span></div>`).join('')}</div></section>`:'';}
function mediaCount(productId, mediaType, ignoreId){return state.images.filter(item=>item.id!==ignoreId&&item.product_id===productId&&(item.media_type||'image')===mediaType).length;}
function mediaGalleryMarkup(productId){const media=[...state.images].filter(item=>item.product_id===productId&&(item.upload_data||item.image_url)).sort((a,b)=>Number(a.sort_order||0)-Number(b.sort_order||0));return media.length?media.map(item=>{const type=item.media_type||'image';const src=item.upload_data||item.image_url;const preview=type==='video'?`<video src="${src}" muted preload="metadata"></video>`:`<img src="${src}" alt="Imagem do produto">`;return `<button type="button" class="media-thumb" data-preview-media="${item.id}" aria-label="Ampliar ${type==='video'?'vídeo':'imagem'}">${preview}</button>`;}).join(''):'<p class="help media-gallery-empty">Nenhuma mídia enviada para este produto.</p>';}
function renderLocationMedia(){const target=$('#locationMediaGallery');if(!target)return;const media=[...state.locationMedia].filter(item=>item.upload_data||item.media_url).sort((a,b)=>Number(a.sort_order||0)-Number(b.sort_order||0));target.innerHTML=media.length?media.map(item=>{const type=item.media_type||'image';const src=item.upload_data||item.media_url;const preview=type==='video'?`<video src="${src}" muted preload="metadata"></video>`:`<img src="${src}" alt="Imagem do local">`;return `<button type="button" class="media-thumb" data-preview-location-media="${item.id}" aria-label="Ampliar ${type==='video'?'vídeo':'imagem'} do local">${preview}</button>`;}).join(''):'<p class="help media-gallery-empty">Nenhuma mídia enviada do local.</p>';}
function renderImages(){}
function renderIngredients(){const target=$('#ingredients');if(!target)return;target.innerHTML=orderedIngredientCategories().map(category=>{const ingredients=state.ingredients.filter(item=>item.restaurant_category_id===category.id);return `<section class="ingredient-table" data-ingredient-category="${category.id}"><div class="ingredient-category-head"><label>Nome da categoria<input data-category-field="name" value="${category.name??''}" aria-label="Nome da categoria"></label><button type="button" class="remove-ingredient-category" data-remove-ingredient-category="${category.id}" aria-label="Remover categoria">×</button></div><div class="ingredient-table-head"><span>Ingrediente</span><span>Unidade</span><span>Custo de compra</span><span>Ativo</span><span></span></div><div class="ingredient-table-body">${ingredients.map(item=>`<div class="ingredient-table-row" data-ingredient-id="${item.id}"><input data-ingredient-field="name" value="${item.name??''}" aria-label="Ingrediente"><select data-ingredient-field="unit" aria-label="Unidade">${['g','kg','ml','l','un','dz'].map(unit=>`<option value="${unit}" ${item.unit===unit?'selected':''}>${unit}</option>`).join('')}</select><input data-ingredient-field="purchase_price_pyg" value="${item.purchase_price_pyg??0}" type="number" min="0" step="0.01" aria-label="Custo de compra em PYG"><select data-ingredient-field="active" aria-label="Ativo"><option value="1" ${item.active!==false&&item.active!==0?'selected':''}>Sim</option><option value="0" ${item.active===false||item.active===0?'selected':''}>Não</option></select><button type="button" class="remove-ingredient" data-remove-ingredient="${item.id}" aria-label="Remover ingrediente">×</button></div>`).join('')||'<p class="help ingredient-table-empty">Nenhum ingrediente nesta categoria.</p>'}</div><button type="button" class="button small secondary add-ingredient-to-category" data-add-ingredient-category="${category.id}">+ Ingrediente</button></section>`;}).join('')||'<p class="help">Nenhuma categoria cadastrada.</p>';}
function setIngredientModalError(msg){
  const el=$('#ingredientModalError');
  if(!el)return;
  if(!msg){ el.hidden=true; el.textContent=''; return; }
  el.textContent=msg;
  el.hidden=false;
}
function openIngredientModal(categoryId){
  const category=state.ingredientCategories.find(c=>c.id===categoryId);
  if(!category)return;
  ingredientModalCategoryId=categoryId;
  ingredientModalSaving=false;
  $('#ingredientModalCategoryLabel').textContent=`Categoria selecionada: ${category.name||'Sem nome'}`;
  $('#ingModalName').value='';
  $('#ingModalUnit').value='g';
  $('#ingModalPrice').value='0';
  $('#ingModalSpec').value='';
  $('#ingredientModalSave').disabled=false;
  $('#ingredientModalSave').textContent='Cadastrar ingrediente';
  setIngredientModalError('');
  $('#ingredientModal').hidden=false;
  requestAnimationFrame(()=>$('#ingModalName')?.focus());
}
function closeIngredientModal(force=false){
  if(!force&&ingredientModalSaving)return;
  ingredientModalCategoryId=null;
  ingredientModalSaving=false;
  const modal=$('#ingredientModal');
  if(modal) modal.hidden=true;
  setIngredientModalError('');
}
async function saveIngredientModal(){
  if(!ingredientModalCategoryId||ingredientModalSaving)return;
  setIngredientModalError('');
  const category=state.ingredientCategories.find(c=>c.id===ingredientModalCategoryId);
  if(!category)return;
  const name=String($('#ingModalName')?.value||'').trim();
  const unit=$('#ingModalUnit')?.value||'g';
  const rawPrice=$('#ingModalPrice')?.value;
  const price=rawPrice===''||rawPrice==null?0:Number(rawPrice);
  const spec=String($('#ingModalSpec')?.value||'').trim();
  if(!name) return setIngredientModalError('Informe o nome do ingrediente.');
  if(!Number.isFinite(price)||price<0) return setIngredientModalError('O custo de compra deve ser maior ou igual a zero.');
  ingredientModalSaving=true;
  const saveBtn=$('#ingredientModalSave');
  saveBtn.disabled=true;
  saveBtn.textContent='Salvando...';
  try{
    const response=await fetch('/api/ingredient-catalog',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        name,
        unit,
        specification:spec||null,
        source_category_id:category.source_category_id||null
      })
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(data.error||'Não foi possível cadastrar o ingrediente na base geral.');
    const created=data.ingredient;
    if(created){
      state.ingredientCatalog.push(created);
      const entry={
        ...ingredientFromCatalog(created,category.id),
        unit,
        purchase_price_pyg:price
      };
      state.ingredients.push(entry);
    }
    closeIngredientModal(true);
    renderIngredients();
    if(state.id) await silentSave();
    notice('Ingrediente cadastrado na base de dados geral e adicionado à categoria.');
  }catch(err){
    ingredientModalSaving=false;
    saveBtn.disabled=false;
    saveBtn.textContent='Cadastrar ingrediente';
    setIngredientModalError(err?.message||'Erro ao cadastrar o ingrediente.');
  }
}
function renderRecipes(){}
function renderCostSummary(){}
function renderAll(){ renderCuisines(); renderLocationMedia(); renderHours(); renderAreas(); renderRestaurantLayout(); renderTableTypes(); renderTables(); renderCategories(); renderProducts(); renderPizzaOptions(); renderImages(); renderIngredients(); renderRecipes(); renderCostSummary(); renderMap(); }
function defaults(type){ const base={id:uid()}; if(type==='hours')return {...base,weekday:1,is_closed:false}; if(type==='areas')return {...base,name:'',kind:'indoor',active:true}; if(type==='tables')return {...base,area_id:'',kind:'indoor',climate_controlled:false,heated:false,capacity_min:1,capacity_max:2,active:true}; if(type==='categories')return {...base,name:'',sort_order:state.categories.length+1,active:true}; if(type==='products')return {...base,category_id:state.categories[0]?.id||'',name:'',price:0,availability_status:'available',active:true,allows_inclusions:0}; if(type==='images')return {...base,product_id:state.products[0]?.id||'',image_type:'official',media_type:'image',sort_order:state.images.length}; if(type==='locationMedia')return {...base,media_type:'image',sort_order:state.locationMedia.length}; if(type==='ingredients')return {...base,name:'',unit:'g',active:true,content_quantity:1,content_unit:'g'}; if(type==='recipes')return {...base,product_id:'',ingredient_id:'',option_group:'base',quantity:0,kind:'fixed',extra_price:0}; }
function addCatalogIngredient(){const code=$('#ingredientCatalogChoice').value; const item=state.ingredientCatalog.find(c=>c.code===code); if(!item)return notice('Selecione um ingrediente do catálogo.',true); if(state.ingredients.some(i=>i.catalog_code===code))return notice('Este ingrediente já foi adicionado.',true); state.ingredients.push(ingredientFromCatalog(item)); renderAll(); }
function collectIngredientTable(){document.querySelectorAll('[data-ingredient-category]').forEach(el=>{const category=state.ingredientCategories.find(item=>item.id===el.dataset.ingredientCategory);const name=el.querySelector('[data-category-field="name"]');if(category&&name)category.name=name.value;el.querySelectorAll('[data-ingredient-id]').forEach(row=>{const ingredient=state.ingredients.find(item=>item.id===row.dataset.ingredientId);if(!ingredient)return;row.querySelectorAll('[data-ingredient-field]').forEach(field=>{let value=field.value;if(field.dataset.ingredientField==='purchase_price_pyg')value=value===''?'':Number(value);if(field.dataset.ingredientField==='active')value=value==='1';ingredient[field.dataset.ingredientField]=value;});});});}
function collectRows(){ document.querySelectorAll('.repeat-row').forEach(el=>{const list=state[el.dataset.type]; if(!Array.isArray(list))return; const obj=list.find(x=>x.id===el.dataset.id); if(!obj)return; el.querySelectorAll('[data-field]').forEach(f=>{if(f.closest('.repeat-row')!==el)return;let v=f.value; if(['weekday','capacity_min','capacity_max','sort_order','price','preparation_time_target_min','quantity','extra_price','content_quantity','purchase_price_pyg'].includes(f.dataset.field)) v=v===''?'':Number(v); if(['is_closed','climate_controlled','heated','active','accessible','is_primary','allows_inclusions'].includes(f.dataset.field))v=v==='1'; obj[f.dataset.field]=v;}); }); document.querySelectorAll('[data-table-summary-id]').forEach(el=>{const table=state.tables.find(item=>item.id===el.dataset.tableSummaryId);if(!table)return;const code=el.querySelector('[data-table-field="table_code"]');if(code)table.table_code=code.value.trim();const kindSelect=el.querySelector('[data-table-field="kind"]');if(kindSelect){table.kind=kindSelect.value;table.area_id=ensureAreaForKind(table.kind).id;}const climSelect=el.querySelector('[data-table-field="climate_controlled"]');if(climSelect)table.climate_controlled=climSelect.value==='1';const heatSelect=el.querySelector('[data-table-field="heated"]');if(heatSelect)table.heated=heatSelect.value==='1';}); collectIngredientTable(); state.cuisines=[...document.querySelectorAll('[data-cuisine]:checked')].map(e=>state.allCuisines.find(c=>c.id===e.dataset.cuisine)); }
function prepareNewCategories(){for(const product of state.products){if(!product._showNewCategory)continue;const name=String(product.new_category_name||'').trim();if(!name)throw new Error('Informe o nome da nova categoria.');const existing=state.categories.find(category=>category.name.localeCompare(name,'pt-BR',{sensitivity:'accent'})===0);const category=existing||{id:uid(),name,sort_order:state.categories.length+1,active:true};if(!existing)state.categories.push(category);product.category_id=category.id;delete product._showNewCategory;delete product.new_category_name;}}
function payload(status){ collectRows(); for(const t of state.tables){if(!t.area_id||!state.areas.some(a=>a.id===t.area_id)){t.area_id=ensureAreaForKind(t.kind||'indoor').id;}} normalizeIngredientCategoryOrder(); prepareNewCategories(); const fd=new FormData($('#restaurantForm')); const baseFields=Object.fromEntries(['name','legal_name','phone','social_url','price_range','currency_code'].map(k=>[k,fd.get(k)])); baseFields.dedicated_waiter_enabled=fd.get('dedicated_waiter_enabled')==='1'?1:0; baseFields.dedicated_waiter_price=fd.get('dedicated_waiter_price')!==''&&fd.get('dedicated_waiter_price')!=null?Number(fd.get('dedicated_waiter_price')):0; baseFields.dedicated_waiter_max_concurrent=fd.get('dedicated_waiter_max_concurrent')!==''&&fd.get('dedicated_waiter_max_concurrent')!=null?parseInt(fd.get('dedicated_waiter_max_concurrent'),10):0; baseFields.accepts_corporate_events=$('[name="accepts_corporate_events"]')?.checked?1:0; baseFields.accepts_birthday_events=$('[name="accepts_birthday_events"]')?.checked?1:0; baseFields.accepts_group_events=$('[name="accepts_group_events"]')?.checked?1:0; baseFields.has_private_event_space=$('[name="has_private_event_space"]')?.checked?1:0; baseFields.events_fixed_menu_available=$('[name="events_fixed_menu_available"]')?.checked?1:0; baseFields.events_max_capacity=fd.get('events_max_capacity')!==''&&fd.get('events_max_capacity')!=null?parseInt(fd.get('events_max_capacity'),10):0; baseFields.events_notes=String(fd.get('events_notes')||'').trim(); const amenities={kids_area:Boolean($('#amenity_kids_area')?.checked),pet_friendly:Boolean($('#amenity_pet_friendly')?.checked),valet_parking:Boolean($('#amenity_valet_parking')?.checked),parking_lot:Boolean($('#amenity_parking_lot')?.checked)}; const tabletPin=String(fd.get('tablet_logout_pin')||'').trim(); if(tabletPin && !/^\d{4,6}$/.test(tabletPin)) throw new Error('O PIN de logout dos tablets deve conter entre 4 e 6 dígitos numéricos.'); if(tabletPin) baseFields.tablet_logout_pin=tabletPin; const locPayload=locationCtrl.getPayload(); if(status==='published'){ if(!state.id && !locationCtrl.hasCoordinates()) throw new Error('Defina e confirme a localização do estabelecimento no mapa antes de publicar.'); if(locationCtrl.hasCoordinates() && !locationCtrl.isConfirmed()) throw new Error('Clique em "Confirmar localização" antes de publicar o restaurante.'); const hasLocationVideo=(state.locationMedia||[]).some(m=>(m.media_type||'image')==='video'); if(!hasLocationVideo) throw new Error('Para finalizar e publicar o restaurante, é obrigatório enviar pelo menos 1 vídeo em "Imagens e vídeo do local" para confirmar a existência do local.'); } const restaurant={...baseFields,...locPayload,status,timezone:'America/Asuncion'}; const completedRecipes=state.recipes.filter(item=>item.product_id&&item.ingredient_id); return {restaurant,amenities,cuisines:state.cuisines,hours:state.hours,areas:state.areas,tables:state.tables,categories:state.categories,products:state.products,images:state.images,locationMedia:state.locationMedia,layoutImageData:state.layoutImageData,ingredientCategories:state.ingredientCategories,ingredients:state.ingredients,recipes:completedRecipes,optionGroups:state.optionGroups,optionValues:state.optionValues}; }
function readFileRawDataUrl(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file);});}
async function readMediaAsDataUrl(file, maxDimension = 1280, quality = 0.78){
  if(!file.type.startsWith('image/')||file.type==='image/gif')return readFileRawDataUrl(file);
  try{
    const raw=await readFileRawDataUrl(file);
    const img=await new Promise((resolve,reject)=>{const el=new Image();el.onload=()=>resolve(el);el.onerror=reject;el.src=raw;});
    const ratio=Math.min(1,maxDimension/Math.max(img.width||1,img.height||1));
    const w=Math.max(1,Math.round((img.width||1)*ratio));
    const h=Math.max(1,Math.round((img.height||1)*ratio));
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d');
    if(!ctx)return raw;
    ctx.fillStyle='#ffffff';
    ctx.fillRect(0,0,w,h);
    ctx.drawImage(img,0,0,w,h);
    const compressed=canvas.toDataURL('image/jpeg',quality);
    return compressed.length<raw.length?compressed:raw;
  }catch(_){return readFileRawDataUrl(file);}
}
async function save(status, successMessage){ try{const bodyStr=JSON.stringify(payload(status));const response=await fetch(state.id?`/api/restaurants/${state.id}`:'/api/restaurants',{method:state.id?'PUT':'POST',headers:{'Content-Type':'application/json'},body:bodyStr});const rawText=await response.text();let data={};try{data=rawText?JSON.parse(rawText):{};}catch(_){if(response.status===413||/Request Entity Too Large/i.test(rawText))throw new Error('O tamanho total das imagens ultrapassou o limite de 4,5 MB por envio na Vercel. Salve com menos fotos por vez ou adicione em etapas.');throw new Error(rawText||'Resposta inválida do servidor.');}if(!response.ok)throw new Error(data.error||'Não foi possível salvar o cadastro.');state.id=data.restaurant.id;state.status=data.restaurant.status||status;localStorage.setItem('booking_selected_restaurant_id',state.id);try{const url=new URL(window.location);url.searchParams.set('id',state.id);window.history.replaceState({},'',url);}catch(_){}state.layoutImageUrl=data.restaurant.layout_image_url||'';state.layoutImageData='';if(Array.isArray(data.locationMedia))state.locationMedia=data.locationMedia;if(Array.isArray(data.images))state.images=data.images;if(Array.isArray(data.tables)){state.tables=data.tables.map(t=>{const area=state.areas.find(a=>a.id===t.area_id);return {...t,kind:t.kind||area?.kind||'indoor',climate_controlled:Boolean(t.climate_controlled!=null?t.climate_controlled:area?.climate_controlled),heated:Boolean(t.heated!=null?t.heated:area?.heated)};});renderRestaurantLayout();renderTables();}if(Array.isArray(data.products)){state.products=data.products;renderProducts();}const pinInput=$('[name="tablet_logout_pin"]');if(pinInput)pinInput.value='';if($('#tabletPinHint'))$('#tabletPinHint').textContent=data.restaurant.has_tablet_logout_pin?'PIN configurado. Preencha apenas se desejar alterar.':'Nenhum PIN definido ainda (somente login de Gestor/Master poderá fazer Logout).';$('#formTitle').textContent=data.restaurant.name;$('#editRestaurant').hidden=false;$('#deleteRestaurant').hidden=false;updatePublishButton(state.status);renderLocationMedia();await listRestaurants();notice(successMessage|| (state.status==='published'?'Restaurante publicado com sucesso.':'Rascunho salvo com sucesso. Você pode continuar editando quando quiser.'));return true;}catch(e){const message=e instanceof TypeError&&/fetch/i.test(e.message)?'Não foi possível conectar ao servidor local. Verifique se a aplicação está aberta em http://localhost:3000 e tente novamente.':e.message;notice(message,true);return false;} }
function loadProfile(data){productFilter.q=''; productFilter.categoryId=''; expandedProductCategoryId=null; closeProductModal(true); closeIngredientModal(true); setIngredientsCollapsed(true); state.id=data.restaurant.id;state.status=data.restaurant.status||'draft';localStorage.setItem('booking_selected_restaurant_id',state.id);try{const url=new URL(window.location);url.searchParams.set('id',state.id);window.history.replaceState({},'',url);}catch(_){}selectedLayoutTableId=null;state.layoutImageUrl=data.restaurant.layout_image_url||'';state.layoutImageData='';ingredientBaseLoaded=false; for(const key of ['cuisines','hours','areas','tables','categories','products','images','locationMedia','ingredientCategories','ingredients','recipes','optionGroups','optionValues','catalogImports'])state[key]=data[key]||[]; state.tables=state.tables.map(t=>{const area=state.areas.find(a=>a.id===t.area_id);return {...t,kind:t.kind||area?.kind||'indoor',climate_controlled:Boolean(t.climate_controlled!=null?t.climate_controlled:area?.climate_controlled),heated:Boolean(t.heated!=null?t.heated:area?.heated)};}); ensureIngredientBase(); for(const [key,value] of Object.entries(data.restaurant)){const field=$(`[name="${key}"]`);if(!field)continue;if(field.type==='checkbox')field.checked=Boolean(value===true||value===1||value==='1');else field.value=value??'';} const amenList=Array.isArray(data.amenities)?data.amenities:[]; const amenMap=new Map(amenList.map(a=>[a.amenity_key,Number(a.active||0)===1])); for(const k of ['kids_area','pet_friendly','valet_parking','parking_lot']){const cb=$(`#amenity_${k}`);if(cb)cb.checked=amenMap.get(k)===true;} const pinInput=$('[name="tablet_logout_pin"]');if(pinInput)pinInput.value='';if($('#tabletPinHint'))$('#tabletPinHint').textContent=data.restaurant.has_tablet_logout_pin?'PIN configurado. Preencha apenas se desejar alterar.':'Nenhum PIN definido ainda (somente login de Gestor/Master poderá fazer Logout).'; if($('#dedicatedWaiterHint')){const aw=Number(data.restaurant.active_waiters_count||0);$('#dedicatedWaiterHint').textContent=aw>0?`Garçons ativos cadastrados: ${aw}. O limite simultâneo não pode ultrapassar ${aw}. O valor entra na conta final da mesa (sem sinal antecipado).`:'Nenhum garçom ativo cadastrado ainda. Cadastre garçons no módulo operacional/BI para habilitar a disponibilidade.';} $('#formTitle').textContent=data.restaurant.name; $('#editRestaurant').hidden=false; $('#deleteRestaurant').hidden=false;updatePublishButton(state.status);renderAll();locationCtrl.loadFromRestaurant(data.restaurant);loadMireProfile(data.restaurant.id);}
async function fetchManagedRestaurants(){
  const res = await fetch('/api/restaurants?scope=manage', { credentials: 'same-origin' });
  if (!res.ok) return [];
  return res.json();
}
async function listRestaurants(){const list=await fetchManagedRestaurants();$('#restaurantList').innerHTML=list.map(r=>`<button type="button" class="restaurant-item ${r.id===state.id?'active':''}" data-restaurant="${r.id}"><strong>${escHtml(r.name)}</strong><small>${escHtml(r.city||'Sem cidade')} · ${r.status==='published'?'Publicado':'Rascunho'} · Editar</small></button>`).join('')||'<p class="help">Nenhum restaurante vinculado à sua conta.</p>';return list;}
function openMediaModal(item){const type=item.media_type||'image';const src=item.upload_data||item.image_url||item.media_url;if(!src)return;$('#mediaModalContent').innerHTML=type==='video'?`<video src="${src}" controls autoplay></video>`:`<img src="${src}" alt="Visualização ampliada">`;$('#mediaModal').hidden=false;}
function closeMediaModal(){ $('#mediaModal').hidden=true;$('#mediaModalContent').innerHTML=''; }
function closeTableTypePicker(){pendingTablePosition=null;$('#tableTypeModal').hidden=true;$('#tableTypeChoices').innerHTML='';}
function openTableTypePicker(position){if(!state.tableTypes.length)return notice('Os tipos de mesa ainda estão sendo carregados. Tente novamente.',true);pendingTablePosition=position;$('#tableTypeChoices').innerHTML=state.tableTypes.map(type=>`<button type="button" class="table-type-choice" data-place-table-type="${type.id}">${tableTypeIcon(type.icon_key)}<span>${type.name}</span></button>`).join('');$('#tableTypeModal').hidden=false;}
function layoutArea(){let area=state.areas.find(item=>item.active!==false);if(!area){area={...defaults('areas'),name:'Salão principal',kind:'indoor',active:true};state.areas.push(area);}return area;}
function nextLayoutTableCode(){let number=state.tables.length+1;let code=`Mesa ${String(number).padStart(2,'0')}`;const used=new Set(state.tables.map(item=>String(item.table_code||'').toLocaleLowerCase('pt-BR')));while(used.has(code.toLocaleLowerCase('pt-BR')))code=`Mesa ${String(++number).padStart(2,'0')}`;return code;}
async function silentSave(){if(!state.id)return false;try{const currentStatus=state.status||'published';const response=await fetch(`/api/restaurants/${state.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload(currentStatus))});if(!response.ok){const err=await response.json().catch(()=>({}));console.warn('Erro ao sincronizar mesas com a base de dados:',err.error);return false;}const data=await response.json().catch(()=>null);if(data&&Array.isArray(data.tables)){state.tables=data.tables.map(t=>{const area=state.areas.find(a=>a.id===t.area_id);return {...t,kind:t.kind||area?.kind||'indoor',climate_controlled:Boolean(t.climate_controlled!=null?t.climate_controlled:area?.climate_controlled),heated:Boolean(t.heated!=null?t.heated:area?.heated)};});}return true;}catch(e){console.warn('Erro ao sincronizar mesas com a base de dados:',e);return false;}}
async function placeTable(typeId){const type=state.tableTypes.find(item=>item.id===typeId);const position=pendingTablePosition;if(!type||!position)return;collectRows();const area=layoutArea();state.tables.push({...defaults('tables'),area_id:area.id,kind:area.kind||'indoor',climate_controlled:false,heated:false,table_code:nextLayoutTableCode(),table_type_id:type.id,capacity_min:type.seat_count,capacity_max:type.seat_count,layout_x:position.x,layout_y:position.y});selectedLayoutTableId=null;closeTableTypePicker();renderRestaurantLayout();renderTables();if(state.id)await silentSave();}
document.addEventListener('click',async e=>{const addTable=e.target.closest('[data-add="tables"]');if(addTable){e.preventDefault();e.stopImmediatePropagation();if(!(state.layoutImageData||state.layoutImageUrl))return notice('Envie o layout antes de posicionar uma mesa.',true);const canvas=$('#restaurantLayoutCanvas');canvas?.scrollIntoView({behavior:'smooth',block:'center'});return;}const choice=e.target.closest('[data-place-table-type]');if(choice){e.preventDefault();e.stopImmediatePropagation();await placeTable(choice.dataset.placeTableType);return;}if(e.target.closest('.table-type-modal-close')||e.target===$('#tableTypeModal')){e.preventDefault();e.stopImmediatePropagation();closeTableTypePicker();return;}const showQrBtn=e.target.closest('[data-show-table-qr]');if(showQrBtn){e.preventDefault();e.stopImmediatePropagation();const targetTableId=showQrBtn.dataset.showTableQr;const table=state.tables.find(item=>item.id===targetTableId);if(!table)return;if(!state.id||!table.pairing_code){const ok=await save(state.status||'draft','Rascunho salvo para gerar o QR Code da mesa.');if(!ok)return;}const refreshedTable=state.tables.find(item=>item.id===targetTableId)||table;window.TableQrModal?.open({restaurantId:state.id,tableId:refreshedTable.id,restaurantName:$('#formTitle')?.textContent||'',tableCode:refreshedTable.table_code});return;}const remove=e.target.closest('[data-remove-table]');if(remove){e.preventDefault();e.stopImmediatePropagation();collectRows();const removedId=remove.dataset.removeTable;state.tables=state.tables.filter(item=>item.id!==removedId);if(selectedLayoutTableId===removedId)selectedLayoutTableId=null;renderRestaurantLayout();renderTables();if(state.id)await silentSave();return;}const tableOnLayout=e.target.closest('[data-layout-table]');if(tableOnLayout){e.preventDefault();e.stopImmediatePropagation();const clickedId=tableOnLayout.dataset.layoutTable;selectedLayoutTableId=(selectedLayoutTableId===clickedId)?null:clickedId;renderRestaurantLayout();return;}const canvas=e.target.closest('[data-layout-canvas]');if(canvas){if(selectedLayoutTableId){selectedLayoutTableId=null;renderRestaurantLayout();return;}e.preventDefault();e.stopImmediatePropagation();const bounds=canvas.getBoundingClientRect();const x=Math.max(0,Math.min(100,((e.clientX-bounds.left)/bounds.width)*100));const y=Math.max(0,Math.min(100,((e.clientY-bounds.top)/bounds.height)*100));openTableTypePicker({x:Number(x.toFixed(3)),y:Number(y.toFixed(3))});}},true);
document.addEventListener('change',e=>{const row=e.target.closest('[data-table-summary-id]');if(!row)return;const table=state.tables.find(item=>item.id===row.dataset.tableSummaryId);if(!table)return;const field=e.target.dataset.tableField;if(!field)return;if(field==='table_code')table.table_code=e.target.value.trim();else if(field==='kind'){table.kind=e.target.value;table.area_id=ensureAreaForKind(table.kind).id;}else if(field==='climate_controlled')table.climate_controlled=e.target.value==='1';else if(field==='heated')table.heated=e.target.value==='1';});
document.addEventListener('click',async e=>{const priorityBtn=e.target.closest('[data-category-priority]');if(priorityBtn){await moveProductCategory(priorityBtn.dataset.categoryId,priorityBtn.dataset.categoryPriority);return;}const toggleCat=e.target.closest('[data-toggle-product-category]');if(toggleCat){const catId=toggleCat.dataset.toggleProductCategory;expandedProductCategoryId=(expandedProductCategoryId===catId)?null:catId;renderProducts();return;}const addInCat=e.target.closest('[data-add-product-category]');if(addInCat){openProductModal(null,addInCat.dataset.addProductCategory);return;}if(e.target.closest('#productModalClose')||e.target.closest('#productModalCancel')||e.target===$('#productModal')){closeProductModal();return;}if(e.target.closest('#productModalSave')){await saveProductModal();return;}const editProd=e.target.closest('[data-edit-product]');if(editProd){openProductModal(editProd.dataset.editProduct);return;}const delProd=e.target.closest('[data-delete-product]');if(delProd){const prodId=delProd.dataset.deleteProduct;const prod=state.products.find(x=>x.id===prodId);if(!confirm(`Excluir o produto “${prod?.name||''}” do cardápio?`))return;state.products=state.products.filter(x=>x.id!==prodId);state.recipes=state.recipes.filter(r=>r.product_id!==prodId);state.images=state.images.filter(i=>i.product_id!==prodId);renderProducts();if(state.id)await silentSave();notice('Produto removido do cardápio.');return;}if(e.target.closest('[data-modal-add-recipe]')&&productModalState){collectProductModalDraft();productModalState.recipes.push({...defaults('recipes'),product_id:productModalState.product.id});renderProductModalBody();return;}const modalRemoveRecipe=e.target.closest('[data-modal-remove-recipe]');if(modalRemoveRecipe&&productModalState){collectProductModalDraft();const recId=modalRemoveRecipe.dataset.modalRemoveRecipe;productModalState.recipes=productModalState.recipes.filter(r=>r.id!==recId);renderProductModalBody();return;}if(e.target.closest('[data-modal-add-media]')&&productModalState){collectProductModalDraft();pendingMedia={...defaults('images'),product_id:productModalState.product.id,scope:'product_modal',sort_order:productModalState.images.length};const upload=$('#mediaUploadInput');upload.value='';upload.click();return;}const modalRemoveMedia=e.target.closest('[data-modal-remove-media]');if(modalRemoveMedia&&productModalState){if(!confirm('Remover esta mídia do produto?'))return;collectProductModalDraft();const imgId=modalRemoveMedia.dataset.modalRemoveMedia;productModalState.images=productModalState.images.filter(i=>i.id!==imgId);renderProductModalBody();return;}if(e.target.closest('#addCatalogIngredient')){collectRows();addCatalogIngredient();return;}if(e.target.closest('#importPizzaCatalog')){if(!state.id)return notice('Salve o restaurante antes de importar o catálogo-base.',true);const response=await fetch(`/api/restaurants/${state.id}/pizza-catalog`,{method:'POST'});const data=await response.json();if(!response.ok)return notice(data.error||'Não foi possível importar o catálogo-base.',true);loadProfile(data);await listRestaurants();notice('Catálogo-base de pizzas importado. Revise preços, custos e fichas técnicas antes de publicar.');return;}const locationPreview=e.target.closest('[data-preview-location-media]');if(locationPreview){openMediaModal(state.locationMedia.find(item=>item.id===locationPreview.dataset.previewLocationMedia));return;}const preview=e.target.closest('[data-preview-media]');if(preview){const mediaItem=productModalState?.images.find(item=>item.id===preview.dataset.previewMedia)||state.images.find(item=>item.id===preview.dataset.previewMedia);if(mediaItem)openMediaModal(mediaItem);return;}if(e.target.closest('.media-modal-close')||e.target===$('#mediaModal')){closeMediaModal();return;}if(e.target.closest('#addLocationMedia')){pendingMedia={...defaults('locationMedia'),scope:'location'};const upload=$('#mediaUploadInput');upload.value='';upload.click();return;}const mediaAdd=e.target.closest('[data-add-media-product]');if(mediaAdd){collectRows();pendingMedia={...defaults('images'),product_id:mediaAdd.dataset.addMediaProduct};const upload=$('#mediaUploadInput');upload.value='';upload.click();return;}const recipeAdd=e.target.closest('[data-add-recipe-product]');if(recipeAdd){collectRows();state.recipes.push({...defaults('recipes'),product_id:recipeAdd.dataset.addRecipeProduct});renderAll();return;}const add=e.target.closest('[data-add]');if(add){collectRows();const targetType=add.dataset.add;if(targetType==='products'){openProductModal(null);return;}const entry=defaults(targetType);state[targetType].push(entry);renderAll();return;}const remove=e.target.closest('.remove-row');if(remove){const parent=remove.closest('.repeat-row');if(!parent)return;if(parent.dataset.type==='images'&&!confirm('Remover esta mídia definitivamente do cadastro?'))return;const removedId=parent.dataset.id;if(Array.isArray(state[parent.dataset.type]))state[parent.dataset.type]=state[parent.dataset.type].filter(x=>x.id!==removedId);if(parent.dataset.type==='products'){state.recipes=state.recipes.filter(recipe=>recipe.product_id!==removedId);state.images=state.images.filter(image=>image.product_id!==removedId);}renderAll();return;}const item=e.target.closest('[data-restaurant]');if(item){const d=await (await fetch(`/api/restaurants/${item.dataset.restaurant}`)).json();loadProfile(d);listRestaurants();return;}});
document.addEventListener('click',async e=>{if(e.target.closest('#toggleIngredientsSection')){setIngredientsCollapsed(!ingredientsSectionCollapsed);return;}if(e.target.closest('#ingredientModalClose')||e.target.closest('#ingredientModalCancel')||e.target===$('#ingredientModal')){closeIngredientModal();return;}if(e.target.closest('#ingredientModalSave')){await saveIngredientModal();return;}if(e.target.closest('#addIngredientCategory')){collectRows();const category={id:uid(),name:nextIngredientCategoryName(),sort_order:state.ingredientCategories.length+1,active:true};state.ingredientCategories.push(category);if(ingredientsSectionCollapsed)setIngredientsCollapsed(false);renderIngredients();focusIngredientCategory(category.id);return;}const addIngredient=e.target.closest('[data-add-ingredient-category]');if(addIngredient){collectRows();openIngredientModal(addIngredient.dataset.addIngredientCategory);return;}const removeIngredient=e.target.closest('[data-remove-ingredient]');if(removeIngredient){collectRows();const id=removeIngredient.dataset.removeIngredient;state.ingredients=state.ingredients.filter(item=>item.id!==id);state.recipes=state.recipes.filter(item=>item.ingredient_id!==id);renderIngredients();return;}const removeIngredientCategory=e.target.closest('[data-remove-ingredient-category]');if(removeIngredientCategory){collectRows();const id=removeIngredientCategory.dataset.removeIngredientCategory;const category=state.ingredientCategories.find(item=>item.id===id);if(!confirm(`Remover a categoria “${category?.name||''}” e seus ingredientes?`))return;const ids=new Set(state.ingredients.filter(item=>item.restaurant_category_id===id).map(item=>item.id));state.ingredientCategories=state.ingredientCategories.filter(item=>item.id!==id);state.ingredients=state.ingredients.filter(item=>item.restaurant_category_id!==id);state.recipes=state.recipes.filter(item=>!ids.has(item.ingredient_id));renderIngredients();}});
function nextIngredientCategoryName(){const base='Nova categoria';let name=base;let number=2;while(state.ingredientCategories.some(category=>String(category.name).toLocaleLowerCase('pt-BR')===name.toLocaleLowerCase('pt-BR')))name=`${base} ${number++}`;return name;}
function focusIngredientCategory(id){requestAnimationFrame(()=>{const field=document.querySelector(`[data-ingredient-category="${id}"] [data-category-field="name"]`);field?.focus();field?.scrollIntoView({behavior:'smooth',block:'center'});});}
document.addEventListener('click',e=>{if(e.target.closest('#addRestaurantLayout')){e.preventDefault();e.stopImmediatePropagation();const picker=$('#layoutUploadInput');picker.value='';picker.click();return;}if(e.target.closest('#previewRestaurantLayout')){e.preventDefault();e.stopImmediatePropagation();openMediaModal({media_type:'image',media_url:state.layoutImageData||state.layoutImageUrl});}},true);
document.addEventListener('change',async e=>{const picker=e.target.closest('#layoutUploadInput');if(!picker)return;e.stopImmediatePropagation();const file=picker.files?.[0];if(!file)return;if(!['image/jpeg','image/png','image/webp','image/gif'].includes(file.type))return notice('O layout deve ser uma imagem JPG, PNG, WEBP ou GIF.',true);if(file.size>15*1024*1024)return notice('A imagem do layout deve ter no máximo 15 MB.',true);state.layoutImageData=await readMediaAsDataUrl(file,1600,0.82);renderRestaurantLayout();},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(!$('#mediaModal').hidden){closeMediaModal();return;}if(ingredientModalCategoryId&&!$('#ingredientModal').hidden){closeIngredientModal();return;}if(productModalState&&!$('#productModal').hidden){closeProductModal();return;}closeTableTypePicker();}});
document.addEventListener('input',e=>{if(e.target.id==='productSearchInput'){productFilter.q=e.target.value;renderProducts();return;}if(productModalState&&e.target.closest('#productModalBody')&&e.target.matches('[data-modal-recipe-field="quantity"]')){collectProductModalDraft();const costEl=$('#productModalBody .ingredient-meta');if(costEl)costEl.textContent=`Custo fixo estimado: ₲ ${Math.round(recipeCost(productModalState.product.id,productModalState.recipes)).toLocaleString('pt-BR')}`;}});
document.addEventListener('change',async e=>{if(e.target.id==='productCategoryFilter'){productFilter.categoryId=e.target.value;if(!productFilter.categoryId)expandedProductCategoryId=null;renderProducts();return;}if(productModalState&&e.target.closest('#productModalBody')){const modalCat=e.target.closest('[data-modal-field="category_id"]');if(modalCat?.value==='__new_category__'){collectProductModalDraft();productModalState.product.category_id='';productModalState.product._showNewCategory=true;productModalState.product.new_category_name='';renderProductModalBody();requestAnimationFrame(()=>$('#productModalBody [data-modal-field="new_category_name"]')?.focus());return;}if(e.target.matches('[data-modal-recipe-field="ingredient_id"],[data-modal-recipe-field="quantity"]')){collectProductModalDraft();renderProductModalBody();return;}}const categoryPicker=e.target.closest('.repeat-row[data-type="products"] [data-field="category_id"]');if(categoryPicker?.value==='__new_category__'){collectRows();const product=state.products.find(item=>item.id===categoryPicker.closest('.repeat-row').dataset.id);if(product){product.category_id='';product._showNewCategory=true;product.new_category_name='';}renderAll();return;}const recipePicker=e.target.closest('.repeat-row[data-type="recipes"] [data-field="ingredient_id"]');if(recipePicker){const selected=recipePicker.value;const recipeId=recipePicker.closest('.repeat-row').dataset.id;collectRows();const recipe=state.recipes.find(item=>item.id===recipeId);if(selected.startsWith('catalog:')&&recipe){const catalogItem=state.ingredientCatalog.find(item=>item.code===selected.slice('catalog:'.length));if(catalogItem){let ingredient=state.ingredients.find(item=>item.catalog_code===catalogItem.code);if(!ingredient){ingredient=ingredientFromCatalog(catalogItem);state.ingredients.push(ingredient);}recipe.ingredient_id=ingredient.id;}}renderAll();return;}const picker=e.target.closest('#mediaUploadInput');if(!picker)return;const item=pendingMedia;const file=picker.files?.[0];pendingMedia=null;if(!item||!file)return;if(item.scope!=='product_modal')collectRows();else collectProductModalDraft();const mediaType=file.type.startsWith('video/')?'video':'image';if(!['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm','video/quicktime'].includes(file.type)){picker.value='';return notice('Formato inválido. Use JPG, PNG, WEBP, GIF, MP4, WEBM ou MOV.',true);}const max=mediaType==='video'?50*1024*1024:10*1024*1024;if(file.size>max){picker.value='';return notice(mediaType==='video'?'O vídeo deve ter no máximo 50 MB.':'Cada imagem deve ter no máximo 10 MB.',true);}const isLocationMedia=item.scope==='location';const isModalProduct=item.scope==='product_modal';const existingCount=isLocationMedia?state.locationMedia.filter(media=>(media.media_type||'image')===mediaType).length:(isModalProduct?productModalState.images.filter(media=>(media.media_type||'image')===mediaType).length:mediaCount(item.product_id,mediaType));const limit=mediaType==='video'?(isLocationMedia?2:1):(isLocationMedia?10:5);if(existingCount>=limit){picker.value='';return notice(isLocationMedia?(mediaType==='video'?'O local já possui dois vídeos.':'O local já possui dez imagens.'):(mediaType==='video'?'Este produto já possui um vídeo.':'Este produto já possui cinco imagens.'),true);}item.media_type=mediaType;item.upload_name=file.name;item.upload_data=await readMediaAsDataUrl(file,1280,0.78);if(isLocationMedia){state.locationMedia.push(item);renderLocationMedia();}else if(isModalProduct&&productModalState){productModalState.images.push(item);renderProductModalBody();}else{state.images.push(item);renderProducts();}});
if($('#newRestaurantSmall'))$('#newRestaurantSmall').onclick=reset; $('#saveDraftBottom').onclick=()=>save(state.status==='published'?'published':'draft'); $('#publishRestaurantBottom').onclick=()=>save('published'); $('#editRestaurant').onclick=()=>{const firstField=$('#restaurantForm input, #restaurantForm select, #restaurantForm textarea'); firstField?.focus();}; $('#deleteRestaurant').onclick=async()=>{if(!confirm('Excluir este rascunho e todos os dados cadastrados?'))return;await fetch(`/api/restaurants/${state.id}`,{method:'DELETE'});reset();listRestaurants();notice('Restaurante excluído.');};
async function loadTableTypes(){try{const response=await fetch('/api/table-types');if(!response.ok)throw new Error('Não foi possível carregar os tipos de mesas.');state.tableTypes=await response.json();renderTableTypes();}catch(error){state.tableTypes=[];renderTableTypes();}}
let initializationAttempts=0;
setTimeout(loadTableTypes,0);
setIngredientsCollapsed(true);
let initializedCadastro = false;
async function init(){
  if (initializedCadastro) return;
  initializedCadastro = true;
  try{
    const cuisinesResponse=await fetch('/api/cuisines');
    if(!cuisinesResponse.ok)throw new Error('Não foi possível carregar as especialidades.');
    state.allCuisines=await cuisinesResponse.json();
    const [catalogResponse,productCategoryResponse]=await Promise.all([fetch('/api/ingredient-catalog'),fetch('/api/product-category-catalog')]);
    if(!catalogResponse.ok||!productCategoryResponse.ok)throw new Error('Não foi possível carregar os catálogos iniciais.');
    const [catalog,productCategoryCatalog]=await Promise.all([catalogResponse.json(),productCategoryResponse.json()]);
    state.ingredientCatalogCategories=catalog.categories;
    state.ingredientCatalog=catalog.ingredients;
    state.productCategoryCatalog=productCategoryCatalog;
    seedProductCategories();
    ensureIngredientBase();
    renderAll();
    const managedList=await listRestaurants();
    const allowedIds=new Set(managedList.map(r=>r.id));
    const urlId=new URLSearchParams(window.location.search).get('id');
    const storedId=localStorage.getItem('booking_selected_restaurant_id');
    const candidateId=(urlId && allowedIds.has(urlId))?urlId:((storedId && allowedIds.has(storedId))?storedId:null);
    if(candidateId){
      try{
        const res=await fetch(`/api/restaurants/${candidateId}`);
        if(res.ok){const profileData=await res.json();loadProfile(profileData);await listRestaurants();}
      }catch(_){}
    }else if(managedList.length>0){
      const found=managedList.find(r=>/churrascaria|chuccarcaria/i.test(r.name))||managedList[0];
      const firstProfile=await (await fetch(`/api/restaurants/${found.id}`)).json();
      loadProfile(firstProfile);
      await listRestaurants();
    }
    $('#notice').innerHTML='';
    initializationAttempts=0;
  }catch(e){
    initializedCadastro = false;
    renderAll();
    initializationAttempts+=1;
    if(initializationAttempts<3){
      notice(`A conexão local ainda está iniciando. Tentando novamente (${initializationAttempts}/3)...`,true);
      setTimeout(init,1200);
      return;
    }
    const detail=e instanceof TypeError&&/fetch/i.test(e.message)?'Não foi possível conectar ao servidor local. Verifique se a aplicação está aberta em http://localhost:3000.':'Não foi possível carregar o cadastro: '+e.message;
    notice(detail,true);
  }
}

// ---------------------------------------------------------------- Fila de Aprovações Master
let activeMasterTab = window.location.hash === '#aprovacoes' ? 'approvals' : 'restaurants';

function switchMasterTab(tab) {
  activeMasterTab = tab === 'approvals' ? 'approvals' : 'restaurants';
  const tabsBar = $('#masterTabsBar');
  const workspace = $('#restaurantsWorkspace');
  const approvalsSec = $('#masterApprovalsSection');
  if (!tabsBar || tabsBar.hidden) return;
  tabsBar.querySelectorAll('[data-master-tab]').forEach(btn => {
    const active = btn.dataset.masterTab === activeMasterTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  if (workspace) workspace.hidden = activeMasterTab === 'approvals';
  if (approvalsSec) approvalsSec.hidden = activeMasterTab !== 'approvals';
  if (activeMasterTab === 'approvals') loadMasterApplications();
}

function appStatusLabel(status) {
  if (status === 'approved') return { cls: 'approved', text: 'Aprovado' };
  if (status === 'rejected') return { cls: 'rejected', text: 'Rejeitado' };
  return { cls: 'pending', text: 'Pendente' };
}

async function loadMasterApplications() {
  const listEl = $('#masterApprovalsList');
  if (!listEl) return;
  const filterVal = $('#masterAppsFilter')?.value || 'pending';
  listEl.innerHTML = '<p class="help">Carregando solicitações...</p>';
  try {
    const res = await fetch(`/api/admin/restaurant-applications?status=${encodeURIComponent(filterVal)}`, { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Falha ao carregar solicitações.');
    const pendingCount = Number(data.counts?.pending || 0);
    const badge = $('#pendingAppsBadge');
    if (badge) {
      badge.textContent = String(pendingCount);
      badge.hidden = pendingCount === 0;
    }
    const apps = data.applications || [];
    if (!apps.length) {
      listEl.innerHTML = '<p class="help">Nenhuma solicitação encontrada neste filtro.</p>';
      return;
    }
    listEl.innerHTML = apps.map(app => {
      const st = appStatusLabel(app.status);
      return `
        <article class="approval-card" data-app-id="${escHtml(app.id)}">
          <div class="approval-video-wrap">
            <video class="approval-video" controls preload="metadata" src="${escHtml(app.confirmation_video_url)}"></video>
            <small class="help" style="margin:0">${escHtml(app.confirmation_video_name || 'Vídeo de confirmação do local')}</small>
          </div>
          <div class="approval-body">
            <div class="approval-head">
              <div>
                <h3>${escHtml(app.restaurant_name)}</h3>
                <p class="approval-meta">${escHtml(app.cuisine_name || 'Especialidade não informada')} · ${escHtml(app.city)}${app.neighborhood ? ` · ${escHtml(app.neighborhood)}` : ''}</p>
              </div>
              <span class="approval-status ${st.cls}">${st.text}</span>
            </div>
            <p class="approval-meta"><strong>Endereço:</strong> ${escHtml(app.address)}${app.phone ? ` · <strong>Tel:</strong> ${escHtml(app.phone)}` : ''}</p>
            ${app.description ? `<p class="approval-meta">${escHtml(app.description)}</p>` : ''}
            <div class="approval-applicant">
              <strong>Solicitante:</strong> ${escHtml(app.applicant_name || '')} (${escHtml(app.applicant_email || '')})
            </div>
            ${app.status === 'pending' ? `
              <div class="approval-actions">
                <textarea data-app-notes placeholder="Observação ou motivo (obrigatório ao rejeitar)"></textarea>
                <div class="approval-btns">
                  <button type="button" class="button small" data-approve-app="${escHtml(app.id)}">Aprovar e criar restaurante</button>
                  <button type="button" class="button ghost small danger" data-reject-app="${escHtml(app.id)}">Rejeitar solicitação</button>
                </div>
              </div>
            ` : `
              ${app.review_notes ? `<p class="approval-meta"><strong>Observação:</strong> ${escHtml(app.review_notes)}</p>` : ''}
              ${app.approved_restaurant_id ? `<div><button type="button" class="button small secondary" data-open-approved-rest="${escHtml(app.approved_restaurant_id)}">Abrir restaurante no editor →</button></div>` : ''}
            `}
          </div>
        </article>
      `;
    }).join('');
  } catch (err) {
    listEl.innerHTML = `<p class="help danger">${escHtml(err.message)}</p>`;
  }
}

async function handleMasterAccountSync(account) {
  const tabsBar = $('#masterTabsBar');
  const isMaster = Boolean(account?.is_master);
  const newSmallBtn = $('#newRestaurantSmall');
  if (newSmallBtn) newSmallBtn.hidden = !isMaster;
  if (tabsBar) tabsBar.hidden = !isMaster;
  if (!isMaster) {
    if ($('#restaurantsWorkspace')) $('#restaurantsWorkspace').hidden = false;
    if ($('#masterApprovalsSection')) $('#masterApprovalsSection').hidden = true;
    return;
  }
  const badge = $('#pendingAppsBadge');
  const pendingCount = Number(account.pending_applications_count || 0);
  if (badge) {
    badge.textContent = String(pendingCount);
    badge.hidden = pendingCount === 0;
  }
  if (window.location.hash === '#aprovacoes') activeMasterTab = 'approvals';
  switchMasterTab(activeMasterTab);
}

$('#masterTabsBar')?.addEventListener('click', ev => {
  const btn = ev.target.closest('[data-master-tab]');
  if (btn) switchMasterTab(btn.dataset.masterTab);
});

$('#masterAppsFilter')?.addEventListener('change', loadMasterApplications);
$('#refreshMasterAppsBtn')?.addEventListener('click', loadMasterApplications);

$('#masterApprovalsList')?.addEventListener('click', async ev => {
  const approveBtn = ev.target.closest('[data-approve-app]');
  const rejectBtn = ev.target.closest('[data-reject-app]');
  const openBtn = ev.target.closest('[data-open-approved-rest]');

  if (openBtn) {
    const restId = openBtn.dataset.openApprovedRest;
    const res = await fetch(`/api/restaurants/${restId}`);
    if (res.ok) {
      loadProfile(await res.json());
      await listRestaurants();
      switchMasterTab('restaurants');
    }
    return;
  }

  if (approveBtn) {
    const appId = approveBtn.dataset.approveApp;
    const card = approveBtn.closest('.approval-card');
    const notes = card?.querySelector('[data-app-notes]')?.value?.trim() || '';
    approveBtn.disabled = true;
    try {
      const res = await fetch(`/api/admin/restaurant-applications/${appId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ review_notes: notes })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha ao aprovar.');
      notice('Solicitação aprovada! Restaurante criado e solicitante promovido a Dono.');
      await loadMasterApplications();
      await listRestaurants();
      window.CustomerAuth?.refresh?.();
    } catch (err) {
      notice(err.message, true);
      approveBtn.disabled = false;
    }
    return;
  }

  if (rejectBtn) {
    const appId = rejectBtn.dataset.rejectApp;
    const card = rejectBtn.closest('.approval-card');
    const notes = card?.querySelector('[data-app-notes]')?.value?.trim() || '';
    if (!notes) {
      notice('Informe o motivo da rejeição no campo de observação.', true);
      card?.querySelector('[data-app-notes]')?.focus();
      return;
    }
    rejectBtn.disabled = true;
    try {
      const res = await fetch(`/api/admin/restaurant-applications/${appId}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ review_notes: notes })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha ao rejeitar.');
      notice('Solicitação rejeitada.');
      await loadMasterApplications();
      window.CustomerAuth?.refresh?.();
    } catch (err) {
      notice(err.message, true);
      rejectBtn.disabled = false;
    }
  }
});

window.addEventListener('role-guard:authorized', ev => {
  handleMasterAccountSync(ev.detail);
  init();
});

window.addEventListener('customer-auth:changed', ev => {
  if (ev.detail && (ev.detail.is_master || ev.detail.is_restaurant_manager)) {
    handleMasterAccountSync(ev.detail);
  }
});

const existingAcc = window.CustomerAuth?.getAccount?.();
if (existingAcc && (existingAcc.is_master || existingAcc.is_restaurant_manager)) {
  handleMasterAccountSync(existingAcc);
  init();
}

// --- CONTROLADOR ADITIVO: MIRE (Perfil de Ambiente e Experiência) ---
const mireState = { collapsed: true, catalog: null, attributes: [], scores: [] };
const MIRE_OPTION_LABELS = {
  natural: 'Natural', intensa: 'Intensa', moderada: 'Moderada', intimista: 'Intimista', luz_de_velas: 'À luz de velas',
  silencioso: 'Silencioso', baixo: 'Baixo', moderado: 'Moderado', elevado: 'Elevado',
  baixa: 'Baixa', media: 'Média', alta: 'Alta',
  classica: 'Clássica', moderna: 'Moderna', rustica: 'Rústica', sofisticada: 'Sofisticada', tematica: 'Temática',
  reduzido: 'Reduzido', amplo: 'Amplo',
  nenhuma: 'Nenhuma', varanda: 'Varanda', jardim: 'Jardim', terraco: 'Terraço', rooftop: 'Rooftop',
  sem_musica: 'Sem música', ambiente: 'Ambiente', instrumental: 'Instrumental', ao_vivo: 'Ao vivo', dj: 'DJ',
  informal: 'Informal', tradicional: 'Tradicional', sofisticado: 'Sofisticado',
  'true': 'Sim', 'false': 'Não'
};
const MIRE_GROUP_LABELS = {
  ambiente: 'Ambiente & Acústica',
  gastronomia: 'Gastronomia',
  servicos: 'Serviços & Estrutura'
};

function setMireCollapsed(collapsed) {
  mireState.collapsed = Boolean(collapsed);
  const section = $('#mireSection');
  const content = $('#mireContent');
  const btn = $('#toggleMireSection');
  if (content) content.hidden = mireState.collapsed;
  if (section) section.classList.toggle('is-collapsed', mireState.collapsed);
  if (btn) {
    const label = mireState.collapsed ? 'Expandir Perfil MIRE' : 'Minimizar Perfil MIRE';
    btn.setAttribute('aria-expanded', String(!mireState.collapsed));
    btn.setAttribute('title', label);
    btn.setAttribute('aria-label', label);
    const iconEl = btn.querySelector('.section-toggle-icon');
    const textEl = btn.querySelector('.section-toggle-text');
    if (iconEl) iconEl.textContent = mireState.collapsed ? '+' : '−';
    if (textEl) textEl.textContent = mireState.collapsed ? 'Expandir' : 'Minimizar';
  }
}

function resetMirePanel() {
  mireState.attributes = [];
  mireState.scores = [];
  setMireCollapsed(true);
  renderMirePanel();
}

function renderMirePanel() {
  const scoresEl = $('#mireScoresPreview');
  const attrsEl = $('#mireAttributesGrid');
  if (!scoresEl || !attrsEl) return;

  if (!state.id) {
    scoresEl.innerHTML = '<p class="help">Salve o rascunho do restaurante primeiro para auto-preencher ou editar o Perfil MIRE.</p>';
    attrsEl.innerHTML = '';
    return;
  }

  scoresEl.innerHTML = (mireState.scores || []).map(sc => {
    const cls = sc.score >= 75 ? 'high' : (sc.score < 45 ? 'low' : '');
    const confPct = Math.round(Number(sc.confidence || 0) * 100);
    const vetoHtml = sc.vetoes?.length ? `<div class="mire-veto-note">⚠ ${escHtml(sc.vetoes[0].label)}</div>` : '';
    return `<article class="mire-score-card">
      <div class="mire-score-head">
        <strong>${escHtml(sc.name)}</strong>
        <span class="mire-score-badge ${cls}">${Number(sc.score || 0)}/100</span>
      </div>
      <div class="mire-score-meta">${escHtml(sc.classification)} · Confiança ${confPct}%</div>
      <div class="mire-score-meta">${escHtml(sc.why_matched || '')}</div>
      ${vetoHtml}
    </article>`;
  }).join('') || '<p class="help">Nenhum índice calculado ainda.</p>';

  const catalogAttrs = mireState.catalog?.attributes || [];
  const attrMap = new Map((mireState.attributes || []).map(a => [a.attribute_key, a]));
  const groups = ['ambiente', 'gastronomia', 'servicos'];

  attrsEl.innerHTML = groups.map(groupKey => {
    const groupAttrs = catalogAttrs.filter(a => a.group_key === groupKey);
    if (!groupAttrs.length) return '';
    const fieldsHtml = groupAttrs.map(def => {
      const current = attrMap.get(def.attribute_key);
      const currentVal = current?.value_text ?? '';
      const srcBadge = current
        ? (current.source === 'owner' ? 'Confirmado pelo proprietário' : 'Sugerido automaticamente')
        : 'Não informado';
      const optsHtml = (def.options || []).map(opt =>
        `<option value="${escHtml(opt)}" ${currentVal === opt ? 'selected' : ''}>${escHtml(MIRE_OPTION_LABELS[opt] || opt)}</option>`
      ).join('');
      return `<label class="mire-attr-item">
        <span>${escHtml(def.label)}</span>
        <select data-mire-attr="${escHtml(def.attribute_key)}">
          <option value="">Não informado</option>
          ${optsHtml}
        </select>
        <span class="mire-attr-src">${escHtml(srcBadge)}</span>
      </label>`;
    }).join('');
    return `<section class="mire-group"><h4>${escHtml(MIRE_GROUP_LABELS[groupKey] || groupKey)}</h4><div class="mire-attr-grid">${fieldsHtml}</div></section>`;
  }).join('');
}

async function loadMireProfile(restaurantId) {
  if (!restaurantId) {
    resetMirePanel();
    return;
  }
  try {
    const res = await fetch(`/api/restaurants/${encodeURIComponent(restaurantId)}/mire`, { credentials: 'same-origin' });
    if (!res.ok) return;
    const data = await res.json();
    mireState.catalog = data.catalog || null;
    mireState.attributes = data.attributes || [];
    mireState.scores = data.scores || [];
    renderMirePanel();
  } catch (err) {
    console.warn('[MIRE] Falha ao carregar perfil:', err);
  }
}

document.addEventListener('click', async e => {
  if (e.target.closest('#toggleMireSection')) {
    setMireCollapsed(!mireState.collapsed);
    if (!mireState.collapsed && state.id && !mireState.catalog) {
      await loadMireProfile(state.id);
    } else {
      renderMirePanel();
    }
    return;
  }

  if (e.target.closest('#mireInferBtn')) {
    if (!state.id) return notice('Salve o restaurante antes de auto-preencher o Perfil MIRE.', true);
    setMireCollapsed(false);
    try {
      const res = await fetch(`/api/restaurants/${encodeURIComponent(state.id)}/mire/infer`, {
        method: 'POST',
        credentials: 'same-origin'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha ao auto-preencher MIRE.');
      mireState.catalog = data.catalog || mireState.catalog;
      mireState.attributes = data.attributes || [];
      mireState.scores = data.scores || [];
      renderMirePanel();
      notice(`MIRE atualizado: ${data.inferred_count || 0} atributo(s) sugerido(s) a partir do cadastro.`);
    } catch (err) {
      notice(err.message, true);
    }
    return;
  }

  if (e.target.closest('#mireSaveBtn')) {
    if (!state.id) return notice('Salve o restaurante antes de salvar o Perfil MIRE.', true);
    setMireCollapsed(false);
    const attributesPayload = {};
    document.querySelectorAll('[data-mire-attr]').forEach(el => {
      attributesPayload[el.dataset.mireAttr] = el.value;
    });
    try {
      const res = await fetch(`/api/restaurants/${encodeURIComponent(state.id)}/mire`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ attributes: attributesPayload })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha ao salvar Perfil MIRE.');
      mireState.catalog = data.catalog || mireState.catalog;
      mireState.attributes = data.attributes || [];
      mireState.scores = data.scores || [];
      renderMirePanel();
      notice('Perfil de Ambiente e Experiência (MIRE) salvo e pontuações recalculadas.');
    } catch (err) {
      notice(err.message, true);
    }
  }
});

setMireCollapsed(true);
