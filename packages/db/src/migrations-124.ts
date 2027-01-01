import type { Migration } from "./migration-types.js"

export const migrations124: ReadonlyArray<Migration> = [
  {
    id: 124,
    name: "compact fleet updates and index expiry",
    leavesNothingBehind: true,
    sql: `
      create index fleet_outbox_created on fleet_outbox(created_at);
      create index fleet_deliveries_received on fleet_deliveries(received_at);
      create index fleet_outbox_updates on fleet_outbox(machine_id, path);

      create temp table fleet_updates as
        select rowid as item, max(rowid) over (
          partition by machine_id, path, json_extract(origin, '$.machineId')
        ) as latest
        from fleet_outbox
        where (path = 'fleet.agents_archived' and json_type(args, '$.agentIds') = 'array')
           or (path = 'fleet.bots' and json_type(args, '$.bots') = 'array');

      update fleet_outbox set args = json_object('agentIds', json(merged.ids))
      from (
        select updates.latest, json_group_array(distinct agent.value) as ids
        from fleet_updates updates join fleet_outbox f on f.rowid = updates.item,
             json_each(f.args, '$.agentIds') agent
        where f.path = 'fleet.agents_archived'
        group by updates.latest
      ) merged where fleet_outbox.rowid = merged.latest;
      delete from fleet_outbox where rowid in (select item from fleet_updates where item <> latest);
      drop table fleet_updates;

      create trigger merge_fleet_archives after insert on fleet_outbox
      when new.path = 'fleet.agents_archived' and json_type(new.args, '$.agentIds') = 'array'
      begin
        update fleet_outbox set args = (
          select json_object('agentIds', json_group_array(distinct agent.value))
          from fleet_outbox f, json_each(f.args, '$.agentIds') agent
          where f.machine_id = new.machine_id and f.path = new.path
            and json_extract(f.origin, '$.machineId') = json_extract(new.origin, '$.machineId')
            and json_type(f.args, '$.agentIds') = 'array'
        ) where rowid = new.rowid;
        delete from fleet_outbox where machine_id = new.machine_id and path = new.path
          and json_extract(origin, '$.machineId') = json_extract(new.origin, '$.machineId')
          and json_type(args, '$.agentIds') = 'array' and rowid <> new.rowid;
      end;

      create trigger replace_fleet_roster after insert on fleet_outbox
      when new.path = 'fleet.bots' and json_type(new.args, '$.bots') = 'array'
      begin
        delete from fleet_outbox where machine_id = new.machine_id and path = new.path
          and json_extract(origin, '$.machineId') = json_extract(new.origin, '$.machineId')
          and json_type(args, '$.bots') = 'array' and rowid <> new.rowid;
      end;
    `
  }
]
