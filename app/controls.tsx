'use client';
import type { ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
/** Shared controls keep Folio's established density and product-specific classes. */
export function AppButton({className='',size,...props}:ComponentProps<typeof Button>){return <Button variant="ghost" size={size===undefined?'sm':size} className={`folio-control ${size===undefined?'h-auto min-h-[32px]':''} ${className}`} {...props}/>}
export function AppInput(props:ComponentProps<typeof Input>){return <Input {...props}/>}
export function AppTextarea(props:ComponentProps<typeof Textarea>){return <Textarea {...props}/>}
