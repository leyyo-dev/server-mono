// The application the benches measure: resources of a bike shop, each with the same five routes
// (list, one, create, change, remove), as the cold-start scenario of the comparisons lays one out.
// Only bench files import this file.
import { Field, Input, NoInput, Output } from '@leyyo/core';
import { Body, Delete, Get, HttpList, Patch, Path, Post } from '@leyyo/common-http';
import { Public } from '@leyyo/security';
import { Controller } from '@leyyo/server';

/** A part of the shop: six fields, as the DTOs of the comparisons have. */
class PartDto {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText')
  brand!: string;
  @Field('leyyo.core.Integer')
  stock!: number;
  @Field('leyyo.core.Integer')
  priceCents!: number;
  @Field('boolean')
  isActive!: boolean;
}

/** The ten parts a list answers. */
const PARTS: readonly PartDto[] = Array.from({ length: 10 }, (_v, index) => ({
  id: index + 1,
  name: `part ${String(index + 1)}`,
  brand: 'leyyo',
  stock: index * 3,
  priceCents: 1990 + index,
  isActive: index % 2 === 0,
}));

/** The part one record answers, as a plain object: it is copied with other values. */
const FIRST = { id: 1, name: 'part 1', brand: 'leyyo', stock: 0, priceCents: 1990, isActive: true };

type AnyController = new () => object;

/**
 * A controller of five routes under `/{name}`, decorated at the call: its classes are new ones
 * each time, so a start can be measured again in one process.
 */
function defineResource(name: string): AnyController {
  class IdDto {
    @Path()
    @Field('leyyo.core.Integer')
    id!: number;
  }

  class NewDto {
    @Body()
    @Field('leyyo.core.PlainText')
    name!: string;
    @Body()
    @Field('leyyo.core.PlainText')
    brand!: string;
    @Body()
    @Field('leyyo.core.Integer')
    stock!: number;
    @Body()
    @Field('leyyo.core.Integer')
    priceCents!: number;
    @Body()
    @Field('boolean')
    isActive!: boolean;
  }

  class ChangeDto {
    @Path()
    @Field('leyyo.core.Integer')
    id!: number;
    @Body()
    @Field('leyyo.core.PlainText | undefined')
    name?: string;
    @Body()
    @Field('leyyo.core.Integer | undefined')
    stock?: number;
  }

  @Public()
  @Controller({ path: `/${name}` })
  class ResourceController {
    @Get()
    @NoInput()
    @Output(HttpList.type(PartDto))
    list(): HttpList<PartDto> {
      return HttpList.of([...PARTS], { limit: 10, offset: 0, total: 10 });
    }

    @Get('/:id')
    @Input(IdDto)
    @Output(PartDto)
    one(input: IdDto): PartDto {
      return { ...FIRST, id: input.id };
    }

    @Post()
    @Input(NewDto)
    @Output(PartDto)
    create(input: NewDto): PartDto {
      return {
        id: 11,
        name: input.name,
        brand: input.brand,
        stock: input.stock,
        priceCents: input.priceCents,
        isActive: input.isActive,
      };
    }

    @Patch('/:id')
    @Input(ChangeDto)
    @Output(PartDto)
    change(input: ChangeDto): PartDto {
      return { ...FIRST, id: input.id, name: input.name ?? 'part' };
    }

    @Delete('/:id')
    @Input(IdDto)
    @Output('undefined')
    remove(): void {
      return undefined;
    }
  }
  return ResourceController;
}

/** `count` controllers (five routes each), named `r0`, `r1`, ... */
export function defineResources(count: number): AnyController[] {
  return Array.from({ length: count }, (_v, index) => defineResource(`r${String(index)}`));
}
