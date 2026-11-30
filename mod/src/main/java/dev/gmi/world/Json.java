package dev.gmi.world;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.Identifier;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.phys.Vec3;

import java.util.Map;

/** JSON shapes shared by the API and events. Names drop the minecraft: namespace (mineflayer's names). */
final class Json {
	private Json() {}

	static String id(Identifier id) { return "minecraft".equals(id.getNamespace()) ? id.getPath() : id.toString(); }
	static String blockName(BlockState s) { return id(BuiltInRegistries.BLOCK.getKey(s.getBlock())); }
	static String dim(Level level) { return id(level.dimension().identifier()); }

	/** name[prop=value,...] */
	static String blockState(BlockState s) {
		StringBuilder b = new StringBuilder(blockName(s));
		Map<Property<?>, Comparable<?>> v = s.getValues();
		if (!v.isEmpty()) {
			b.append('[');
			boolean first = true;
			for (Map.Entry<Property<?>, Comparable<?>> e : v.entrySet()) {
				if (!first) b.append(',');
				first = false;
				b.append(e.getKey().getName()).append('=').append(valueName(e.getKey(), e.getValue()));
			}
			b.append(']');
		}
		return b.toString();
	}

	@SuppressWarnings({"unchecked", "rawtypes"})
	private static String valueName(Property p, Comparable v) { return p.getName(v); }

	static JsonArray pos(BlockPos p) { JsonArray a = new JsonArray(); a.add(p.getX()); a.add(p.getY()); a.add(p.getZ()); return a; }
	static JsonArray vec(Vec3 v) { JsonArray a = new JsonArray(); a.add(r(v.x)); a.add(r(v.y)); a.add(r(v.z)); return a; }
	static double r(double d) { return Math.round(d * 100) / 100.0; }

	static JsonObject item(ItemStack s) {
		if (s == null || s.isEmpty()) return null;
		JsonObject o = new JsonObject();
		o.addProperty("item", id(BuiltInRegistries.ITEM.getKey(s.getItem())));
		o.addProperty("count", s.getCount());
		if (s.isDamageableItem()) o.addProperty("damage", s.getDamageValue() + "/" + s.getMaxDamage());
		if (s.getCustomName() != null) o.addProperty("name", s.getCustomName().getString());
		return o;
	}

	/** who or what an entity is, for events */
	static JsonObject entityRef(Entity e) {
		JsonObject o = new JsonObject();
		o.addProperty("id", e.getId());
		o.addProperty("type", id(BuiltInRegistries.ENTITY_TYPE.getKey(e.getType())));
		if (e.getCustomName() != null || e instanceof net.minecraft.world.entity.player.Player) o.addProperty("name", e.getName().getString());
		return o;
	}

	static JsonObject entity(Entity e) {
		JsonObject o = entityRef(e);
		o.addProperty("uuid", e.getUUID().toString());
		o.addProperty("dim", dim(e.level()));
		o.add("pos", vec(e.position()));
		o.addProperty("yaw", r(e.getYRot()));
		if (e instanceof LivingEntity l) {
			o.addProperty("health", r(l.getHealth()));
			o.addProperty("max_health", r(l.getMaxHealth()));
			JsonObject held = item(l.getMainHandItem());
			if (held != null) o.add("holds", held);
		}
		if (e instanceof ItemEntity it) o.add("stack", item(it.getItem()));
		if (e.getVehicle() != null) o.addProperty("riding", id(BuiltInRegistries.ENTITY_TYPE.getKey(e.getVehicle().getType())));
		return o;
	}
}
